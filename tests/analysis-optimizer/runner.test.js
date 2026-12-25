// src/ui/features/optimizer/runner.js: the search's blocks on batch workers, the main-thread fallback, cancel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearch, advanceSearch, searchFinished, searchResult, createOptimizer, optimizerResult, runOptimizerSync } from '../../src/analysis/optimizer.js';
import { createBatchHandler } from '../../src/ui/batch.worker.js';
import { startSearchJob, poolSize, MAX_WORKERS } from '../../src/ui/features/optimizer/runner.js';
import { fakeRow, fakeCandidates, fakeBaseline, fakeWorker, essence, demoPlay } from './helpers.js';

const spec = (over) => ({ baseline: fakeBaseline(), candidates: fakeCandidates(12), score: (r) => r.yards, seedBase: 7, rungs: [4, 8, 16], keep: 1 / 3, heldOut: 30, topK: 2, runRow: fakeRow, ...(over || {}) });
const reference = (over) => { const job = createSearch(spec(over)); while (!searchFinished(job)) advanceSearch(job, 100); return essence(searchResult(job)); };
const boom = () => { throw new Error('the page must not simulate while workers are alive'); };

test('poolSize: leaves a core for the page, at least one worker, at most MAX_WORKERS', () => {
  assert.equal(poolSize(1), 1);
  assert.equal(poolSize(2), 1);
  assert.equal(poolSize(4), 3);
  assert.equal(poolSize(16), MAX_WORKERS);
  assert.equal(poolSize(8, 2), 2);
  assert.equal(poolSize(undefined), 1);
});

test('workers run every block; the result equals the synchronous search', async () => {
  const workers = [];
  const job = { search: createSearch(spec({ runRow: boom })) };
  const seen = [];
  const h = startSearchJob(job, { onProgress: (done, total, mode) => seen.push([done, total, mode]) }, { cores: 4, createWorker: () => { const w = fakeWorker(fakeRow); workers.push(w); return w; } });
  assert.equal(await h.promise, job);
  assert.equal(h.mode(), 'worker');
  assert.equal(workers.length, 3);
  assert.ok(workers.every((w) => w.terminated), 'the pool is shut down when the search ends');
  assert.ok(workers.every((w) => w.runs > 0), 'every worker took blocks');
  assert.equal(essence(searchResult(job.search)), reference());
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i][0] <= seen[i][1]);
  const last = seen[seen.length - 1];
  assert.equal(last[0], last[1]);
  assert.equal(last[2], 'worker');
});

test('no worker available (file:// without Blob workers): the page runs the search in slices', async () => {
  let ticks = 0;
  const job = { search: createSearch(spec()) };
  const h = startSearchJob(job, { onProgress: () => { ticks++; } }, { cores: 4, createWorker: () => null });
  await h.promise;
  assert.equal(h.mode(), 'main');
  assert.ok(ticks > 1, 'progress is reported between slices');
  assert.equal(essence(searchResult(job.search)), reference());
  const off = { search: createSearch(spec()) };
  let made = 0;
  await startSearchJob(off, { useWorker: false }, { createWorker: () => { made++; return fakeWorker(fakeRow); } }).promise;
  assert.equal(made, 0);
  assert.equal(essence(searchResult(off.search)), reference());
});

test('startSearchJob never simulates inside the caller', async () => {
  let rows = 0;
  const job = { search: createSearch(spec({ runRow: (p, s, i) => { rows++; return fakeRow(p, s, i); } })) };
  const h = startSearchJob(job, {}, { createWorker: () => null });
  assert.equal(rows, 0);
  await h.promise;
  assert.ok(rows > 0);
});

test('a worker that dies mid-search gives its block back; a worker that never starts is replaced by the page', async () => {
  const workers = [];
  const job = { search: createSearch(spec()) };
  const h = startSearchJob(job, {}, { cores: 3, createWorker: () => { const w = fakeWorker(fakeRow, { failOnRun: workers.length === 0 ? 2 : 0 }); workers.push(w); return w; } });
  await h.promise;
  assert.equal(workers.length, 2);
  assert.equal(essence(searchResult(job.search)), reference());
  assert.equal(h.mode(), 'worker');

  // every worker dies -> the page finishes the job
  const all = { search: createSearch(spec()) };
  const h2 = startSearchJob(all, {}, { cores: 3, createWorker: () => fakeWorker(fakeRow, { failOnRun: 2 }) });
  await h2.promise;
  assert.equal(h2.mode(), 'main');
  assert.equal(essence(searchResult(all.search)), reference());

  // a worker that never says "ready": the start timeout drops it (the timeout is injected, not waited for)
  const silent = { search: createSearch(spec()) };
  const timers = [];
  const h3 = startSearchJob(silent, {}, {
    cores: 2, createWorker: () => fakeWorker(fakeRow, { ready: false }),
    setTimeout: (fn, ms) => { if (ms > 1000) { timers.push(fn); return timers.length; } return setTimeout(fn, ms); },
    clearTimeout: (id) => { if (typeof id !== 'number') clearTimeout(id); },
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(timers.length, 1);
  timers[0]();
  await h3.promise;
  assert.equal(h3.mode(), 'main');
  assert.equal(essence(searchResult(silent.search)), reference());
});

test('cancel: workers are told to stop, the plays that finished are kept, nothing more runs', async () => {
  const workers = [];
  const job = { search: createSearch(spec({ blockSize: 4 })) };
  let h = null;
  let cancelledAt = -1;
  h = startSearchJob(job, { onProgress: (done) => { if (done >= 40 && cancelledAt < 0) { cancelledAt = done; h.cancel(); } } }, { cores: 4, createWorker: () => { const w = fakeWorker(fakeRow); workers.push(w); return w; } });
  await h.promise;
  const res = searchResult(job.search);
  assert.equal(res.status, 'cancelled');
  assert.ok(res.plays >= 30 && res.plays < Number(JSON.parse(reference({ blockSize: 4 })).plays), `${res.plays} plays kept`);
  assert.ok(workers.some((w) => w.cancelled.size > 0), 'busy workers got a cancel message');
  assert.ok(workers.every((w) => w.terminated));
  assert.ok(res.ranked.some((r) => r.train.n > 0));
  h.cancel(); // harmless afterwards
  const main = { search: createSearch(spec()) };
  let h2 = null;
  let n = 0;
  let clock = 0;
  // a clock that moves 6 ms per reading: every slice is two plays long, whatever the machine
  h2 = startSearchJob(main, { onProgress: () => { if (++n === 2) h2.cancel(); } }, { createWorker: () => null, now: () => (clock += 6) });
  await h2.promise;
  assert.equal(searchResult(main.search).status, 'cancelled');
  assert.ok(searchResult(main.search).plays > 0 && searchResult(main.search).plays <= 8, `${searchResult(main.search).plays} plays`);
});

test('the app\'s real batch worker handler runs an optimizer job to the same ranking as the synchronous run', async () => {
  const play = demoPlay();
  const opts = { budget: { id: 't', label: 't', rungs: [2, 4], keep: 1 / 3, heldOut: 4, topK: 1, depth: 1, beam: 1, partners: 1 }, kinds: ['protection'], seedBase: 31 };
  const expected = runOptimizerSync(play, opts);
  const makeWorker = () => {
    const w = { onmessage: null, onerror: null, terminated: false };
    const post = (m) => setTimeout(() => { if (!w.terminated && w.onmessage) w.onmessage({ data: JSON.parse(JSON.stringify(m)) }); }, 0);
    const handler = createBatchHandler(post);
    w.postMessage = (m) => { handler(JSON.parse(JSON.stringify(m))); };
    w.terminate = () => { w.terminated = true; };
    post({ type: 'ready' });
    return w;
  };
  const job = createOptimizer(play, { ...opts, runRow: boom });
  await startSearchJob(job, {}, { cores: 3, createWorker: makeWorker }).promise;
  const got = optimizerResult(job);
  assert.equal(got.status, 'done');
  assert.equal(JSON.stringify(got.ranked.map((r) => [r.id, r.train, r.heldOut])), JSON.stringify(expected.ranked.map((r) => [r.id, r.train, r.heldOut])));
});
