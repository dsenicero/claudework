// The shared-bundle worker start-up as the page sees it (Phase 4): batchClient reads the worker source from the
// placeholder element the bundle runtime prepared, wraps it in ONE Blob URL per entry and falls back cleanly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import {
  embeddedWorkerSource, createEmbeddedWorker, createBatchWorker, workerSupport, startBatch, WORKER_SCRIPT_ID,
} from '../../src/ui/batchClient.js';
import { buildHtml, sharedEntrySource } from '../../scripts/build.mjs';
import { writeTree } from '../build/helpers.js';

function withGlobals(globals, fn) {
  const saved = {};
  for (const k of Object.keys(globals)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: globals[k], configurable: true, writable: true });
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(globals)) {
      if (saved[k]) Object.defineProperty(globalThis, k, saved[k]);
      else delete globalThis[k];
    }
  }
}

test('embeddedWorkerSource / workerSupport: missing document, missing element, empty placeholder, throwing getter', () => {
  assert.equal(embeddedWorkerSource('gl-worker-batch'), '', 'no document (node)');
  assert.equal(workerSupport().ok, false);
  const els = {
    'gl-worker-batch': { textContent: '' },
    full: { textContent: 'self.x=1;' },
    broken: { get textContent() { throw new Error('nope'); } },
  };
  class FakeWorker { constructor(url) { this.url = url; } }
  withGlobals({ document: { getElementById: (id) => els[id] || null }, Worker: FakeWorker }, () => {
    assert.equal(embeddedWorkerSource('missing'), '');
    assert.equal(embeddedWorkerSource('broken'), '');
    assert.equal(embeddedWorkerSource('full'), 'self.x=1;');
    // The placeholder is in the page but the bundle runtime did not fill it (a hand-edited file): no worker, and
    // startBatch runs on the main thread instead of waiting for a worker that would never answer.
    assert.equal(workerSupport().ok, false);
    assert.match(workerSupport().reason, /not embedded/);
    assert.equal(createBatchWorker(), null);
    assert.equal(createEmbeddedWorker('missing'), null);
    els['gl-worker-batch'].textContent = 'self.postMessage({type:"ready"});';
    assert.equal(workerSupport().ok, true);
    const a = createBatchWorker();
    const b = createBatchWorker();
    assert.ok(a instanceof FakeWorker && b instanceof FakeWorker);
    assert.match(a.url, /^blob:/);
    assert.equal(a.url, b.url, 'one Blob URL per entry, reused for every worker');
    const c = createEmbeddedWorker('full');
    assert.notEqual(c.url, a.url);
  });
  withGlobals({ document: { getElementById: () => ({ textContent: 'x' }) }, Worker: class { constructor() { throw new Error('SecurityError'); } } }, () => {
    assert.equal(createEmbeddedWorker('blocked'), null, 'a throwing Worker constructor is a clean "no worker"');
  });
  withGlobals({ document: { getElementById: () => ({ textContent: 'x' }) }, Worker: undefined }, () => {
    assert.equal(createEmbeddedWorker('none'), null);
    assert.equal(workerSupport().ok, false);
  });
});

test('startBatch: with no usable worker the batch runs on the main thread (mode main)', async () => {
  const calls = [];
  const job = startBatch({ any: 'play' }, { n: 3, seedBase: 5 }, {
    createWorker: () => null,
    runBatch: async (play, opts) => { calls.push([play, opts.n, opts.seedBase]); return { n: opts.n, plays: [], stats: { n: opts.n } }; },
  });
  const r = await job.promise;
  assert.equal(r.mode, 'main');
  assert.equal(job.mode(), 'main');
  assert.deepEqual(calls, [[{ any: 'play' }, 3, 5]]);
});

test('the real batch worker entry: page text -> placeholder -> worker source runs a batch and matches the main thread', async () => {
  const tree = await writeTree({
    'tpl.html': '<!DOCTYPE html><html><head><style>/*__CSS__*/</style></head><body><script>/*__JS__*/</script></body></html>',
    'main.mjs': 'globalThis.__pageBooted = true;\n',
  });
  try {
    const r = await buildHtml({
      entry: tree.file('main.mjs'), template: tree.file('tpl.html'), css: [], minify: true,
      extraScripts: [{ id: WORKER_SCRIPT_ID, entry: 'src/ui/batch.worker.js' }],
    });
    const scripts = [...r.html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
    assert.equal(scripts.length, 2);
    assert.equal(scripts[0][2], '');
    const mainJs = scripts[1][2];
    // 1. The page: the runtime gives the placeholder its source.
    const placeholder = {};
    const page = vm.createContext({ document: { currentScript: { textContent: mainJs, parentNode: null }, getElementById: (id) => (id === WORKER_SCRIPT_ID ? placeholder : null) } });
    vm.runInContext(mainJs, page);
    assert.equal(page.__pageBooted, true);
    assert.equal(placeholder.textContent, sharedEntrySource(WORKER_SCRIPT_ID, mainJs));
    // 2. The worker: that source, in a context without a document, answers a run request.
    const posted = [];
    let resolveDone;
    const done = new Promise((res) => { resolveDone = res; });
    const self = { importScripts() {}, onmessage: null, postMessage: (m) => { posted.push(m); if (m.type === 'done' || m.type === 'error') resolveDone(m); } };
    const worker = vm.createContext({ self, setTimeout, clearTimeout, console, performance });
    vm.runInContext(placeholder.textContent, worker);
    assert.equal(worker.__pageBooted, undefined, 'the page entry does not run in the worker');
    assert.deepEqual(JSON.parse(JSON.stringify(posted[0])), { type: 'ready' });
    const { defaultPlay } = await import('../../src/ui/store.js').then((m) => ({ defaultPlay: m.initialState().play }));
    self.onmessage({ data: { type: 'run', id: 1, play: JSON.parse(JSON.stringify(defaultPlay)), opts: { n: 6, seedBase: 4242, chunk: 3 } } });
    const msg = await done;
    assert.equal(msg.type, 'done', msg.message);
    const viaWorker = JSON.parse(JSON.stringify(msg.result));
    // 3. The same batch through the native modules on this thread: identical rows and statistics.
    const { runBatch } = await import('../../src/analysis/montecarlo.js');
    const direct = JSON.parse(JSON.stringify(await runBatch(JSON.parse(JSON.stringify(defaultPlay)), { n: 6, seedBase: 4242, chunk: 3 })));
    assert.equal(viaWorker.n, 6);
    assert.deepEqual(viaWorker.stats, direct.stats);
    assert.deepEqual(viaWorker.plays, direct.plays);
    assert.ok(posted.some((m) => m.type === 'progress'));
  } finally {
    await tree.cleanup();
  }
});
