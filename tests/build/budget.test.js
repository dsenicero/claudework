// Size budget and self-containment of the real single-file build (Phase 4).
//
// The file must stay small enough to open quickly on a phone from local storage: two Web Workers used to embed a
// copy of the engine each (4.78 MB in Phase 3). They now share the app's module registry, and comments / white
// space are stripped. If this test fails because a feature grew the bundle, look at what was added before raising
// the number.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { main, findExternalRefs, sharedEntrySource, ENTRY_GLOBAL } from '../../scripts/build.mjs';
import { writeTree } from './helpers.js';

/** Budget for index.html in bytes (decimal megabytes: 2.5 MB). */
export const BUDGET_BYTES = 2_500_000;
/** The unminified debug build (--no-minify) may be larger, but must not carry a second engine either. */
export const BUDGET_PLAIN_BYTES = 3_600_000;

let built = null;
async function buildOnce() {
  if (!built) {
    built = (async () => {
      const tree = await writeTree({ 'keep.txt': '' });
      try {
        const min = await main(['--out', tree.file('min/index.html'), '--quiet']);
        const plain = await main(['--out', tree.file('plain/index.html'), '--quiet', '--no-minify']);
        return { min, plain };
      } finally {
        await tree.cleanup();
      }
    })();
  }
  return built;
}

const scriptsOf = (html) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => ({ attrs: m[1], body: m[2] }));

test('budget: the default build is under 2.5 MB and reports no minifier fallback', async () => {
  const { min, plain } = await buildOnce();
  assert.equal(min.minify, true);
  assert.deepEqual(min.warnings, [], 'no module fell back to unminified text and no link warning');
  assert.ok(min.bytes < BUDGET_BYTES, `index.html is ${min.bytes} bytes, budget ${BUDGET_BYTES}`);
  assert.ok(plain.bytes < BUDGET_PLAIN_BYTES, `--no-minify index.html is ${plain.bytes} bytes, budget ${BUDGET_PLAIN_BYTES}`);
  assert.ok(min.bytes < plain.bytes * 0.85, 'minifying saves at least 15 %');
  // The same modules, in the same order, in both builds.
  assert.deepEqual(min.modules.map((m) => m.path), plain.modules.map((m) => m.path));
});

test('budget: one copy of the engine - the workers add only their own entry modules and an empty placeholder each', async () => {
  const { min } = await buildOnce();
  assert.ok(min.extra.length >= 2, 'batch and montecarlo workers are part of the build');
  const found = scriptsOf(min.html);
  const inert = found.filter((s) => /type="text\/plain"/.test(s.attrs));
  assert.equal(inert.length, min.extra.length);
  for (const s of inert) assert.equal(s.body, '', 'worker placeholders carry no source');
  for (const e of min.extra) {
    assert.ok(e.bytes < 120, `${e.id} adds ${e.bytes} bytes of HTML`);
    assert.equal(e.ownModules, 1, `${e.id} adds one module (its entry) to the app graph`);
    assert.ok(e.modules.length > 20, `${e.id} reaches the engine through the shared registry`);
  }
  assert.ok(min.sharedBytes < 20_000, `the worker entries add ${min.sharedBytes} bytes to the main script`);
  for (const marker of ['src/sim/engine.js ----', 'src/analysis/montecarlo.js ----', 'src/core/constants.js ----']) {
    assert.equal(min.html.split(marker).length - 1, 1, `${marker} appears once`);
  }
  // Executable scripts: exactly one (the app). Everything else in the file is inert.
  assert.equal(found.filter((s) => !/type=/.test(s.attrs)).length, 1);
});

test('budget: the worker source is the main script plus one line, and runs only the worker entry', async () => {
  const { min } = await buildOnce();
  const found = scriptsOf(min.html);
  const mainJs = found[found.length - 1].body;
  for (const e of min.extra) {
    assert.equal(e.js, sharedEntrySource(e.id, mainJs));
    const posted = [];
    const self = { postMessage: (x) => posted.push(x), importScripts() {}, onmessage: null };
    // No document, no window: a UI module that ran here would throw.
    const ctx = vm.createContext({ self, setTimeout, clearTimeout, console, performance });
    vm.runInContext(e.js, ctx);
    assert.equal(self[ENTRY_GLOBAL], e.id);
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: 'ready' }], `${e.id} announces itself`);
    assert.equal(typeof self.onmessage, 'function');
    assert.equal(ctx.__GL, undefined, 'the app did not boot inside the worker');
  }
});

test('budget: nothing in the file can reach the network (static scan)', async () => {
  const { min } = await buildOnce();
  assert.deepEqual(findExternalRefs(min.html), []);
  // URLs in the script: only XML namespace identifiers (never fetched).
  const urls = [...new Set(min.html.match(/https?:\/\/[^"'`\s)<]*/g) || [])];
  assert.deepEqual(urls.filter((u) => !/^http:\/\/www\.w3\.org\/(2000\/svg|1999\/xhtml|1999\/xlink)$/.test(u)), []);
  // No API that loads or evaluates code / data from elsewhere.
  for (const re of [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /sendBeacon/, /EventSource/, /importScripts\s*\(/, /\beval\s*\(/, /new\s+Function\s*\(/, /navigator\.serviceWorker/]) {
    assert.ok(!re.test(min.html), `the bundle contains ${re}`);
  }
  // No external stylesheet, font, image or script elements.
  assert.ok(!/<link\b(?![^>]*href="data:)[^>]*>/i.test(min.html), 'only data: links');
  assert.ok(!/@font-face|@import/i.test(min.html));
  assert.equal((min.html.match(/<meta name="viewport"[^>]*>/g) || []).length, 1);
  assert.match(min.html, /<meta name="viewport" content="[^"]*width=device-width[^"]*initial-scale=1[^"]*viewport-fit=cover[^"]*">/);
});
