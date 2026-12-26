// src/ui/features/montecarlo/runner.js + src/ui/montecarlo.worker.js: workers, main-thread fallback, cancel.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startLabBatch, labWorkerSupport, createLabWorker, workerCountFor, sliceIndices, MAX_WORKERS, MIN_PLAYS_PER_WORKER, WORKER_START_MS,
} from '../../src/ui/features/montecarlo/runner.js';
import { createLabHandler } from '../../src/ui/montecarlo.worker.js';
import { runBatchSync, aggregate } from '../../src/analysis/montecarlo.js';
import { demoPlay, fakeLabWorker, plain } from './helpers.js';

const PLAY = demoPlay();
const SEED = 31337;
const N = 48;
const REF = runBatchSync(PLAY, { n: N, seedBase: SEED, spatial: true });

test('no browser: no worker support (with a reason); the batch runs on the main thread and matches runBatchSync', async () => {
  assert.equal(labWorkerSupport().ok, false);
  assert.ok(labWorkerSupport().reason.length > 0);
  assert.equal(createLabWorker(), null);
  const seen = [];
  const job = startLabBatch(PLAY, { n: 12, seedBase: SEED, spatial: true, onRows: (rows, done, total, mode) => seen.push([rows.length, done, total, mode]) });
  const result = await job.promise;
  assert.equal(result.mode, 'main');
  assert.equal(job.mode(), 'main');
  assert.equal(result.workers, 0);
  assert.equal(result.cancelled, false);
  assert.deepEqual(result.plays, REF.plays.slice(0, 12));
  assert.deepEqual(result.stats, aggregate(REF.plays.slice(0, 12)));
  assert.equal(seen.reduce((s, x) => s + x[0], 0), 12, 'every row was streamed exactly once');
  assert.deepEqual(seen[seen.length - 1].slice(1), [12, 12, 'main']);
  for (let k = 1; k < seen.length; k++) assert.ok(seen[k][1] > seen[k - 1][1], 'progress only goes up');
});

test('worker path and main-thread path agree: identical rows, statistics and seed base (4 workers, sliced batch)', async () => {
  const workers = [];
  const seen = [];
  const job = startLabBatch(PLAY, { n: N, seedBase: SEED, spatial: true, onRows: (rows, done, total, mode) => seen.push([done, total, mode]) },
    { createWorker: () => { const w = fakeLabWorker(); workers.push(w); return w; }, cores: 8 });
  const viaWorkers = await job.promise;
  assert.equal(workers.length, 2, `${N} plays are worth ${Math.floor(N / MIN_PLAYS_PER_WORKER)} workers`);
  assert.equal(viaWorkers.mode, 'worker');
  assert.equal(viaWorkers.workers, 2);
  assert.ok(workers.every((w) => w.terminated), 'workers are terminated when their slice is done');
  assert.deepEqual(workers.map((w) => w.posted[0].opts).map((o) => [o.start, o.n]), [[0, 24], [24, 24]]);
  assert.ok(seen.every((s) => s[2] === 'worker' && s[1] === N));
  assert.equal(seen[seen.length - 1][0], N);

  const onMain = await startLabBatch(PLAY, { n: N, seedBase: SEED, spatial: true, useWorker: false }).promise;
  assert.equal(onMain.mode, 'main');
  assert.deepEqual(viaWorkers.plays, onMain.plays);
  assert.equal(JSON.stringify(viaWorkers.stats), JSON.stringify(onMain.stats), 'bit-identical statistics');
  assert.deepEqual(onMain.plays, REF.plays, 'and both equal the synchronous reference batch');
  assert.deepEqual(onMain.stats, REF.stats);
  assert.equal(viaWorkers.seedBase, SEED);
  assert.equal(viaWorkers.n, N);
  assert.equal(viaWorkers.requested, N);
});

test('coverage comparison through workers: same seeds for every coverage, same result as the synchronous batch', async () => {
  const ids = ['cover1', 'cover3', 'tampa2'];
  const ref = runBatchSync(PLAY, { n: 14, seedBase: SEED, coverageIds: ids });
  const viaWorkers = await startLabBatch(PLAY, { n: 14, seedBase: SEED, coverageIds: ids }, { createWorker: () => fakeLabWorker(), cores: 4 }).promise;
  assert.equal(viaWorkers.workers, 2, '42 plays: two workers, seven play indices each');
  assert.deepEqual(viaWorkers.plays, ref.plays);
  assert.deepEqual(viaWorkers.stats, ref.stats);
  assert.deepEqual(Object.keys(viaWorkers.byCoverage), ids);
  for (const id of ids) {
    assert.deepEqual(viaWorkers.byCoverage[id].stats, ref.byCoverage[id].stats);
    assert.deepEqual(viaWorkers.byCoverage[id].plays.map((r) => r.seed), ref.byCoverage.cover1.plays.map((r) => r.seed));
  }
  assert.ok(viaWorkers.plays.every((r) => !('sp' in r)), 'no spatial samples unless asked for');
  const onMain = await startLabBatch(PLAY, { n: 14, seedBase: SEED, coverageIds: ids, useWorker: false }).promise;
  assert.deepEqual(onMain.plays, ref.plays);
});

test('cancel on the main thread: resolves with exactly the plays that finished', async () => {
  let job;
  const result = await new Promise((resolve) => {
    job = startLabBatch(PLAY, { n: 400, seedBase: SEED, spatial: true, onRows: (rows, done) => { if (done >= 5) job.cancel(); } });
    job.promise.then(resolve);
  });
  assert.equal(result.cancelled, true);
  assert.equal(result.requested, 400);
  assert.ok(result.n >= 5 && result.n < 60, `stopped early (${result.n} plays)`);
  assert.equal(result.plays.length, result.n);
  assert.deepEqual(result.plays, REF.plays.slice(0, result.n), 'the finished plays are the first plays of the batch, unchanged');
  assert.deepEqual(result.stats, aggregate(result.plays), 'statistics count only completed simulations');
});

test('cancel with workers: every worker stops, rows are real plays of the batch, nothing is duplicated', async () => {
  const workers = [];
  let job;
  const result = await new Promise((resolve) => {
    job = startLabBatch(PLAY, { n: 400, seedBase: SEED, onRows: (rows, done) => { if (done >= 10) job.cancel(); } },
      { createWorker: () => { const w = fakeLabWorker(); workers.push(w); return w; }, cores: 8 });
    job.promise.then(resolve);
  });
  assert.equal(workers.length, MAX_WORKERS);
  assert.equal(result.cancelled, true);
  assert.ok(result.n >= 10 && result.n < 200, `stopped early (${result.n} plays)`);
  assert.ok(workers.every((w) => w.terminated));
  assert.ok(workers.every((w) => w.posted.some((m) => m.type === 'cancel')));
  assert.equal(new Set(result.plays.map((r) => r.i)).size, result.n, 'no play twice');
  const whole = runBatchSync(PLAY, { n: 400, seedBase: SEED, shouldCancel: (() => { let k = 0; return () => k++ > 110; })() });
  for (const row of result.plays) if (row.i < whole.n) assert.deepEqual(row, whole.plays[row.i]);
  for (let k = 1; k < result.plays.length; k++) assert.ok(result.plays[k].i > result.plays[k - 1].i, 'canonical order');
  assert.deepEqual(result.stats, aggregate(result.plays));
});

test('cancel before anything ran: an empty, cancelled result', async () => {
  const job = startLabBatch(PLAY, { n: 50, seedBase: SEED });
  job.cancel();
  const result = await job.promise;
  assert.equal(result.n, 0);
  assert.equal(result.cancelled, true);
  assert.equal(result.stats.n, 0);
});

test('fallbacks: a worker that dies mid-batch, fails on run, or never becomes ready is replaced by the main thread', async () => {
  // dies after its second 'rows' message: the main thread finishes the slice without repeating the delivered rows
  const dying = [];
  const a = await startLabBatch(PLAY, { n: N, seedBase: SEED, spatial: true },
    { createWorker: () => { const w = fakeLabWorker({ failAfterRows: dying.length === 0 ? 2 : -1 }); dying.push(w); return w; }, cores: 3 }).promise;
  assert.equal(a.mode, 'mixed');
  assert.deepEqual(a.plays, REF.plays);
  assert.deepEqual(a.stats, REF.stats);
  assert.ok(dying[0].terminated);

  const b = await startLabBatch(PLAY, { n: 22, seedBase: SEED, spatial: true }, { createWorker: () => fakeLabWorker({ failOnRun: true }), cores: 2 }).promise;
  assert.equal(b.mode, 'mixed', 'a worker was started, the main thread did the work');
  assert.deepEqual(b.plays, REF.plays.slice(0, 22));

  // never says 'ready': the start timer fires (the injected timer runs it at once instead of after 4 s)
  assert.ok(WORKER_START_MS >= 1000);
  const silent = [];
  const timers = [];
  const c = await startLabBatch(PLAY, { n: 22, seedBase: SEED, spatial: true }, {
    createWorker: () => { const w = { postMessage() {}, terminate() { w.terminated = true; } }; silent.push(w); return w; },
    cores: 2,
    setTimeout: (fn, ms) => { timers.push(ms); return setTimeout(fn, ms === WORKER_START_MS ? 5 : ms); },
    clearTimeout,
  }).promise;
  assert.ok(timers.includes(WORKER_START_MS));
  assert.ok(silent[0].terminated);
  assert.deepEqual(c.plays, REF.plays.slice(0, 22));

  // the factory returns nothing (workers blocked): straight to the main thread
  const dflt = await startLabBatch(PLAY, { n: 22, seedBase: SEED, spatial: true }, { createWorker: () => null, cores: 8 }).promise;
  assert.equal(dflt.mode, 'main');
  assert.deepEqual(dflt.plays, REF.plays.slice(0, 22));
});

test('seed base defaults to the play seed; a play that cannot be simulated rejects with a readable message', async () => {
  const p = demoPlay();
  p.seed = 2024;
  const r = await startLabBatch(p, { n: 4 }).promise;
  assert.equal(r.seedBase, 2024);
  assert.deepEqual(plain(r.plays), runBatchSync(p, { n: 4 }).plays);
  await assert.rejects(startLabBatch(null, { n: 4 }).promise, /cannot be simulated/);
  const empty = await startLabBatch(PLAY, { n: 0, seedBase: 1 }).promise;
  assert.equal(empty.n, 0);
  assert.equal(empty.cancelled, false);
});

test('worker handler protocol: rows are streamed, then done; cancel and errors are reported', async () => {
  const out = [];
  const handler = createLabHandler((m) => out.push(JSON.parse(JSON.stringify(m))), { pause: () => new Promise((r) => setTimeout(r, 0)) });
  await handler({ type: 'run', id: 7, play: PLAY, opts: { n: 10, start: 20, seedBase: SEED, spatial: true } });
  assert.equal(out[out.length - 1].type, 'done');
  assert.equal(out[out.length - 1].cancelled, false);
  const rows = out.filter((m) => m.type === 'rows').flatMap((m) => m.rows);
  assert.ok(out.filter((m) => m.type === 'rows').length >= 2, 'more than one message: the page sees progress');
  assert.deepEqual(rows, REF.plays.slice(20, 30));
  assert.ok(out.every((m) => m.id === 7));

  // skip: resume a slice after its first rows were already delivered
  out.length = 0;
  await handler({ type: 'run', id: 8, play: PLAY, opts: { n: 10, start: 20, seedBase: SEED, spatial: true, skip: 6 } });
  assert.deepEqual(out.filter((m) => m.type === 'rows').flatMap((m) => m.rows), REF.plays.slice(26, 30));

  // with a clock the slice is time-boxed: one play per message when every play "takes" longer than the box
  out.length = 0;
  let t = 0;
  const timed = createLabHandler((m) => out.push(m), { now: () => (t += 1000), pause: () => Promise.resolve() });
  await timed({ type: 'run', id: 9, play: PLAY, opts: { n: 3, seedBase: SEED } });
  assert.deepEqual(out.map((m) => m.type), ['rows', 'rows', 'rows', 'done']);

  out.length = 0;
  const p = handler({ type: 'run', id: 10, play: PLAY, opts: { n: 200, seedBase: SEED } });
  handler({ type: 'cancel', id: 10 });
  await p;
  assert.deepEqual(out, [{ type: 'done', id: 10, cancelled: true }]);

  out.length = 0;
  handler({ type: 'run', id: 11, play: null, opts: { n: 2 } });
  assert.equal(out[0].type, 'error');
  assert.equal(out[0].id, 11);
  assert.equal(handler({ type: 'nonsense' }), null);
  assert.equal(handler(null), null);
});

test('workerCountFor / sliceIndices', () => {
  assert.equal(workerCountFor(10, 8), 1, 'a tiny batch is not worth a second worker');
  assert.equal(workerCountFor(100, 8), MAX_WORKERS);
  assert.equal(workerCountFor(10000, 2), 1, 'one core is left for the page');
  assert.equal(workerCountFor(10000, 1), 1);
  assert.equal(workerCountFor(10000, 3), 2);
  assert.equal(workerCountFor(10000, 64), MAX_WORKERS);
  assert.equal(workerCountFor(10000, 64, 2), 2);
  assert.equal(workerCountFor(10000, undefined), 1);
  assert.deepEqual(sliceIndices(10, 3), [{ start: 0, n: 4 }, { start: 4, n: 3 }, { start: 7, n: 3 }]);
  assert.deepEqual(sliceIndices(2, 4), [{ start: 0, n: 1 }, { start: 1, n: 1 }]);
  assert.deepEqual(sliceIndices(7, 1), [{ start: 0, n: 7 }]);
  for (const [n, k] of [[10000, 4], [999, 3], [1, 1]]) {
    const s = sliceIndices(n, k);
    assert.equal(s.reduce((a, x) => a + x.n, 0), n);
    for (let i = 1; i < s.length; i++) assert.equal(s[i].start, s[i - 1].start + s[i - 1].n);
  }
});
