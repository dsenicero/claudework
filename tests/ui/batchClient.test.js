// src/ui/batchClient.js + src/ui/batch.worker.js: worker protocol, cancel, and the main-thread fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startBatch, workerSupport, createBatchWorker, WORKER_START_MS } from '../../src/ui/batchClient.js';
import { createBatchHandler } from '../../src/ui/batch.worker.js';
import { runBatchSync } from '../../src/analysis/montecarlo.js';
import { createStore } from '../../src/ui/store.js';

const demoPlay = () => createStore().getState().play;

/** A Worker-like object backed by the real worker message handler, delivering messages asynchronously. */
function fakeWorker({ ready = true, failOnRun = false } = {}) {
  const w = { terminated: false, posted: [], onmessage: null, onerror: null };
  const toPage = (m) => setTimeout(() => { if (!w.terminated && w.onmessage) w.onmessage({ data: JSON.parse(JSON.stringify(m)) }); }, 0);
  const handler = createBatchHandler(toPage);
  w.postMessage = (m) => {
    w.posted.push(m);
    const copy = JSON.parse(JSON.stringify(m));
    setTimeout(() => {
      if (w.terminated) return;
      if (failOnRun && copy.type === 'run') { if (w.onerror) w.onerror({ preventDefault() {} }); return; }
      handler(copy);
    }, 0);
  };
  w.terminate = () => { w.terminated = true; };
  if (ready) toPage({ type: 'ready' });
  return w;
}

test('no browser: workerSupport says why, createBatchWorker is null, startBatch runs on the main thread', async () => {
  assert.equal(workerSupport().ok, false);
  assert.ok(workerSupport().reason.length > 0);
  assert.equal(createBatchWorker(), null);
  const play = demoPlay();
  const seen = [];
  const job = startBatch(play, { n: 6, seedBase: 11, onProgress: (done, total, mode) => seen.push([done, total, mode]) });
  const result = await job.promise;
  assert.equal(result.mode, 'main');
  assert.equal(job.mode(), 'main');
  assert.equal(result.n, 6);
  assert.deepEqual(seen[seen.length - 1], [6, 6, 'main']);
  assert.deepEqual(result.plays, runBatchSync(play, { n: 6, seedBase: 11 }).plays, 'same rows as the synchronous runner');
});

test('worker path: identical rows to the main-thread path, progress reported, worker terminated', async () => {
  const play = demoPlay();
  let w;
  const seen = [];
  const job = startBatch(play, { n: 6, seedBase: 11, chunk: 2, onProgress: (d, t, mode) => seen.push([d, t, mode]) }, { createWorker: () => (w = fakeWorker()) });
  const result = await job.promise;
  assert.equal(result.mode, 'worker');
  assert.equal(job.mode(), 'worker');
  assert.deepEqual(seen, [[2, 6, 'worker'], [4, 6, 'worker'], [6, 6, 'worker']]);
  assert.equal(w.terminated, true);
  const main = await startBatch(play, { n: 6, seedBase: 11, useWorker: false }).promise;
  assert.deepEqual(result.plays, main.plays);
  assert.deepEqual(result.stats, main.stats);
  assert.equal(result.cancelled, false);
});

test('coverage comparison goes through the worker unchanged', async () => {
  const play = demoPlay();
  const ids = ['cover3', 'cover1'];
  const viaWorker = await startBatch(play, { n: 3, seedBase: 5, coverageIds: ids }, { createWorker: () => fakeWorker() }).promise;
  const sync = runBatchSync(play, { n: 3, seedBase: 5, coverageIds: ids });
  assert.deepEqual(Object.keys(viaWorker.byCoverage), Object.keys(sync.byCoverage));
  assert.deepEqual(viaWorker.plays, sync.plays);
});

test('cancel: resolves with the completed rows only, in both modes', async () => {
  const play = demoPlay();
  for (const deps of [{ createWorker: () => fakeWorker() }, { createWorker: () => null }]) {
    let job = null;
    job = startBatch(play, { n: 40, seedBase: 3, chunk: 2, onProgress: (done) => { if (done >= 4) job.cancel(); } }, deps);
    const r = await job.promise;
    assert.equal(r.cancelled, true);
    assert.ok(r.n >= 4 && r.n < 40, `stopped early (${r.n})`);
    assert.equal(r.plays.length, r.n);
    assert.equal(r.stats.n, r.n, 'statistics describe exactly the completed rows');
    assert.deepEqual(r.plays, runBatchSync(play, { n: 40, seedBase: 3 }).plays.slice(0, r.n));
  }
});

test('fallbacks: worker error, worker that never becomes ready, postMessage that throws', async () => {
  const play = demoPlay();
  const expected = runBatchSync(play, { n: 4, seedBase: 9 }).plays;

  let w1;
  const a = await startBatch(play, { n: 4, seedBase: 9 }, { createWorker: () => (w1 = fakeWorker({ failOnRun: true })) }).promise;
  assert.equal(a.mode, 'main');
  assert.equal(w1.terminated, true);
  assert.deepEqual(a.plays, expected);

  // never ready: the start-up timer (injected, fired by hand) switches to the main thread
  let fire = null;
  let delay = 0;
  const silent = { postMessage() {}, terminate() { silent.terminated = true; } };
  const jobB = startBatch(play, { n: 4, seedBase: 9 }, { createWorker: () => silent, setTimeout: (fn, ms) => { fire = fn; delay = ms; return 1; }, clearTimeout: () => {} });
  assert.equal(jobB.mode(), 'worker');
  assert.equal(delay, WORKER_START_MS);
  fire();
  const b = await jobB.promise;
  assert.equal(b.mode, 'main');
  assert.equal(silent.terminated, true);
  assert.deepEqual(b.plays, expected);

  const throwing = { postMessage() { throw new Error('DataCloneError'); }, terminate() {} };
  const c = await startBatch(play, { n: 4, seedBase: 9 }, { createWorker: () => throwing }).promise;
  assert.equal(c.mode, 'main');
  assert.deepEqual(c.plays, expected);
});

test('errors: a batch that cannot run rejects with the engine message; the caller\'s play is never touched', async () => {
  await assert.rejects(startBatch(null, { n: 2 }, { createWorker: () => fakeWorker() }).promise, /PlayConfig/);
  await assert.rejects(startBatch(null, { n: 2 }).promise, /PlayConfig/);
  const play = demoPlay();
  const before = JSON.stringify(play);
  await startBatch(play, { n: 2, coverageIds: ['cover1'] }).promise;
  assert.equal(JSON.stringify(play), before);
});

test('worker handler ignores junk and reports failures as error messages', async () => {
  const out = [];
  const h = createBatchHandler((m) => out.push(m), () => { throw new Error('boom'); });
  assert.equal(h(null), null);
  assert.equal(h({ type: 'nope' }), null);
  await h({ type: 'run', id: 7, play: {}, opts: {} });
  assert.deepEqual(out, [{ type: 'error', id: 7, message: 'boom' }]);
});
