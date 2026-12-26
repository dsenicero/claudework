import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundle, BuildError } from '../../scripts/build.mjs';
import { FIXTURES, evalBundle, bundleAndEval, nativeVsBundle, writeTree } from './helpers.js';

const APP_ENTRY = path.join(FIXTURES, 'app', 'entry.js');
const ERR = (name) => path.join(FIXTURES, 'errors', name);

let nativeAppPromise = null;
function nativeApp() {
  // Native evaluation happens once per process: reset the globals the fixture logs into first.
  if (!nativeAppPromise) {
    globalThis.__glFixtureLog = [];
    globalThis.__glFixtureSideEffect = 0;
    nativeAppPromise = import(pathToFileURL(APP_ENTRY).href);
  }
  return nativeAppPromise;
}

test('bundle: fixture app behaves exactly like native ESM (sync results, evaluation order, exports)', async () => {
  const native = await nativeApp();
  const want = JSON.stringify(native.run());
  const { exports, result } = await bundleAndEval(APP_ENTRY);
  const got = JSON.stringify(exports.run());
  assert.equal(got, want);
  assert.deepEqual(Object.keys(exports), Object.keys(native));
  assert.equal(result.modules.length, 12);

  const parsed = JSON.parse(got);
  // Spot checks so the comparison cannot pass vacuously.
  assert.deepEqual(parsed.log, [
    'side-effect', 'math', 'tricky', 'cycle-b:start', 'cycle-b:end', 'cycle-a:start', 'cycle-a:end', 'counter',
    'shapes', 'barrel', 'nosemi', 'async-gen', 'side-effect-2', 'entry:start', 'entry:end',
  ]);
  assert.equal(parsed.sideEffects, 1, 'a module imported twice is evaluated once');
  assert.deepEqual(parsed.before, { counter: 0, total: 10, label: 'start', liveCounter: 0 });
  assert.deepEqual(parsed.after, { counter: 2, total: 20, label: 'count:2', liveCounter: 2, viaKey: 'key' });
  assert.deepEqual(parsed.modes, ['initial', 'swapped']);
  assert.equal(parsed.cycle.described, 'module-b sees module-a');
  assert.equal(parsed.cycle.shadowed, 'local value!');
  assert.equal(parsed.cycle.keyed, 'key, not a reference');
  assert.equal(parsed.cycle.table.keyOnly.A_NAME, 'a key');
  assert.equal(parsed.cycle.table.nested.A_NAME, 'module-a');
  assert.equal(parsed.evenAtLoad, true);
  assert.equal(parsed.tricky.s2, "export * from './nope.js'");
  assert.match(parsed.tricky.t1, /import '\.\/multi-line-template\.js'\n3 and nested import\("y"\) 4 5/);
  assert.equal(parsed.tricky.closingTag, '</script><!-- <script> </SCRIPT>');
  assert.deepEqual(parsed.nosemi.slice(0, 7), [[2, 4, 6], 1, 2, 10, 99, [40, 50], 7]);
});

test('bundle: async functions and async generators behave like native ESM', async () => {
  const native = await nativeApp();
  const { exports } = await bundleAndEval(APP_ENTRY);
  assert.equal(JSON.stringify(await exports.runAsync()), JSON.stringify(await native.runAsync()));
  assert.deepEqual(JSON.parse(JSON.stringify(await exports.runAsync())), { later: 42, agen: [1, 2, 3] });
});

test('bundle: exports of the entry are live getters and classes keep identity across re-exports', async () => {
  const { exports } = await bundleAndEval(APP_ENTRY);
  exports.run();
  const before = exports.counter;
  exports.increment();
  assert.equal(exports.counter, before + 1);
  assert.equal(exports.product(6, 7), 42);
  assert.equal(new exports.Vec(1, 2).plus(new exports.Vec(1, 1)).x, 2);
  assert.throws(() => { 'use strict'; exports.counter = 5; }, TypeError);
});

test('bundle: output is a single classic script, source text is preserved, result metadata is complete', async () => {
  const r = await bundle({ entry: APP_ENTRY });
  assert.equal(typeof r.js, 'string');
  assert.equal(r.bytes, Buffer.byteLength(r.js));
  assert.ok(r.js.startsWith('(function(){'));
  // No module syntax survives outside strings/comments: the bundle must parse as a classic Script.
  assert.doesNotThrow(() => new Function(r.js));
  // Untouched source: comments and exact formatting are still there.
  assert.ok(r.js.includes("const s1 = 'import { a } from \"./nope.js\"; export default 1;';"));
  assert.ok(r.js.includes('// import { nope } from \'./does-not-exist.js\';'));
  assert.ok(r.js.includes('function add(a, b) {\n  return a + b;\n}'));
  const entry = r.modules.at(-1);
  assert.equal(entry.path, 'tests/build/fixtures/app/entry.js');
  assert.equal(entry.id, r.modules.length - 1);
  assert.ok(entry.imports.includes('tests/build/fixtures/app/math.js'));
  assert.deepEqual(r.modules.map((m) => m.id), r.modules.map((_, i) => i));
  for (const m of r.modules) {
    assert.ok(path.isAbsolute(m.file));
    assert.ok(m.bytes > 0);
  }
  // Dependencies are emitted before their importers (except inside cycles).
  const idOf = (suffix) => r.modules.find((m) => m.path.endsWith(suffix)).id;
  assert.ok(idOf('math.js') < idOf('shapes.js'));
  assert.ok(idOf('shapes.js') < idOf('entry.js'));
});

test('bundle: immutable non-cyclic imports become plain local consts (hot-path friendly), live ones are rewritten', async () => {
  const r = await bundle({ entry: APP_ENTRY });
  const section = (name) => {
    const start = r.js.indexOf(`${name} ----`);
    const end = r.js.indexOf('// ---- [', start);
    return r.js.slice(start, end < 0 ? undefined : end);
  };
  const shapes = section('shapes.js');
  assert.match(shapes, /const add=__gl_m\d+\.add,mul=__gl_m\d+\.mul;/);
  assert.ok(shapes.includes('return new Vec(add(this.x, o.x), add(this.y, o.y));'));
  const entry = section('entry.js');
  assert.match(entry, /times=__gl_m\d+\.mul/);
  assert.match(entry, /const before = \{ counter: __gl_m\d+\.counter, total: __gl_m\d+\.total, label: __gl_m\d+\.label, liveCounter: __gl_m\d+\.counter \};/);
  assert.doesNotMatch(entry, /const [^;\n]*\bcounter=__gl_m/);
  const cycleB = section('cycle-b.js');
  assert.match(cycleB, /return n === 0 \? false : __gl_m\d+\.isEven\(n - 1\);/);
  assert.ok(cycleB.includes("keyOnly: { A_NAME: 'a key', isEven: 'another key' },"));
  assert.ok(cycleB.includes("isEven() { return 'class method'; }"));
});

test('bundle: a shadowed cyclic import is reported as a warning and still behaves correctly', async () => {
  const r = await bundle({ entry: APP_ENTRY });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /cycle-a\.js:\d+: import 'B_NAME' is shadowed/);
});

test('bundle: minify removes comments and insignificant white space without changing behaviour', async () => {
  const native = await nativeApp();
  const plain = await bundle({ entry: APP_ENTRY, globalName: '__fx' });
  const min = await bundle({ entry: APP_ENTRY, globalName: '__fx', minify: true });
  assert.ok(min.bytes < plain.bytes);
  assert.ok(!min.js.includes("// import { nope } from './does-not-exist.js';"));
  assert.ok(!/\n[ \t]*\n\(globalThis/.test(min.js));
  assert.ok(!/^[ \t]+\S/m.test(min.js.replace(/`[^`]*`/g, '``')), 'no indentation left outside template literals');
  assert.deepEqual(min.warnings, plain.warnings, 'every module round-tripped through the minifier');
  const a = evalBundle(min.js).exports;
  // The log differs from the native run only if evaluation order changed; everything else must match too.
  assert.equal(JSON.stringify(a.run()), JSON.stringify(native.run()));
});

test('bundle: globalName validation and missing entry', async () => {
  await assert.rejects(bundle({ entry: APP_ENTRY, globalName: 'not valid' }), TypeError);
  await assert.rejects(bundle({}), TypeError);
  await assert.rejects(bundle({ entry: path.join(FIXTURES, 'nope.js') }), (err) => err instanceof BuildError && /entry module not found/.test(err.message));
});

const unsupported = [
  ['default-export.js', 3, /default exports are not supported/],
  ['export-star.js', 4, /'export \*' is not supported/],
  ['import-star.js', 1, /import \* as/],
  ['import-default.js', 2, /default imports are not supported/],
  ['import-default-named.js', 1, /default imports are not supported/],
  ['dynamic-import.js', 4, /dynamic import\(\) is not supported/],
  ['import-meta.js', 3, /import\.meta is not supported/],
  ['missing-file.js', 2, /cannot resolve '\.\/not-there\.js'/],
  ['missing-export.js', 4, /'\.\/ok\.js' does not export 'nope'/],
  ['bare-specifier.js', 2, /unsupported module specifier 'node:fs'/],
  ['syntax-error.js', 3, /syntax error: /],
  ['unterminated-string.js', 2, /unterminated string literal/],
  ['top-level-await.js', 4, /top-level await is not supported/],
  ['undeclared-export.js', 3, /'ghost', which is not declared/],
  ['duplicate-export.js', 3, /duplicate export 'a'/],
  ['shadow-live.js', 4, /live binding 'live'.*shadowed/],
  ['nested-export.js', 3, /only allowed at the top level/],
  ['import-attributes.js', 1, /import attributes are not supported/],
  ['reexport-loop.js', 1, /circular re-export of 'a'/],
];
for (const [name, line, re] of unsupported) {
  test(`bundle: fails loudly with file:line for ${name}`, async () => {
    await assert.rejects(bundle({ entry: ERR(name) }), (err) => {
      assert.ok(err instanceof BuildError, `expected BuildError, got ${err && err.stack}`);
      assert.match(err.message, re);
      assert.equal(err.line, line);
      assert.ok(path.isAbsolute(err.file));
      assert.match(err.message, new RegExp(`^tests/build/fixtures/errors/[\\w-]+\\.js:${line}: `));
      return true;
    });
  });
}

test('bundle: errors in a dependency name the dependency file, not the entry', async () => {
  const tree = await writeTree({
    'entry.mjs': "import { a } from './dep.mjs';\nexport const b = a;\n",
    'dep.mjs': 'export const a = 1;\n\n\n\nexport default a;\n',
  });
  try {
    await assert.rejects(bundle({ entry: tree.file('entry.mjs') }), (err) => {
      assert.equal(err.file, tree.file('dep.mjs'));
      assert.equal(err.line, 5);
      return true;
    });
  } finally {
    await tree.cleanup();
  }
});

test('bundle: imports are hoisted, shared modules evaluate once, order matches native', async () => {
  const r = await nativeVsBundle({
    'entry.mjs': [
      "__log.push('entry:body');",
      'export function run() { return { v: value(), shared: getShared(), twice: getSharedAgain(), log: __log.slice() }; }',
      "import { value } from './a.mjs';",
      "import { getShared } from './sub/b.mjs'",
      "import { getShared as getSharedAgain } from './sub/../sub/b.mjs'",
      "import './c.mjs'",
    ].join('\n'),
    'a.mjs': "__log.push('a');\nimport { shared } from './shared.mjs';\nexport function value() { return shared.n + 1; }\n",
    'sub/b.mjs': "__log.push('b');\nimport { shared } from '../shared.mjs';\nexport const getShared = () => shared.n;\n",
    'c.mjs': "__log.push('c');\nimport { shared } from './shared.mjs';\nshared.n += 100;\n",
    'shared.mjs': "__log.push('shared');\nexport const shared = { n: 1 };\n",
  }, 'entry.mjs');
  assert.equal(r.bundleOut, r.nativeOut);
  assert.equal(r.bundleLog, r.nativeLog);
  assert.equal(r.bundleLog, JSON.stringify(['shared', 'a', 'b', 'c', 'entry:body']));
  assert.equal(r.result.modules.length, 5);
});

test('bundle: three-module cycle with live let binding and re-export through a barrel', async () => {
  const r = await nativeVsBundle({
    'entry.mjs': [
      "import { ping, state, hits } from './index.mjs';",
      'export function run() {',
      '  const first = { hits, state: state() };',
      '  ping(3);',
      '  return { first, hits, state: state(), text: `${hits} hits`, arr: [hits, hits + 1], obj: { hits }, neg: -hits, t: typeof hits };',
      '}',
    ].join('\n'),
    'index.mjs': "export { ping } from './a.mjs';\nexport { state, hits } from './c.mjs';\n",
    'a.mjs': "import { pong } from './b.mjs';\nexport function ping(n) { return n > 0 ? pong(n - 1) : 'done'; }\n",
    'b.mjs': "import { record } from './c.mjs';\nimport { ping } from './a.mjs';\nexport function pong(n) { record(); return ping(n); }\n",
    'c.mjs': [
      "import { ping } from './a.mjs';",
      'export let hits = 0;',
      'export function record() { hits += 1; }',
      'export function state() { return { hits, pingType: typeof ping }; }',
    ].join('\n'),
  }, 'entry.mjs');
  assert.equal(r.bundleOut, r.nativeOut);
  assert.equal(JSON.parse(r.bundleOut).hits, 3);
  assert.equal(JSON.parse(r.bundleOut).first.hits, 0);
});

test('bundle: semicolon-free, CRLF and unusual formatting', async () => {
  const r = await nativeVsBundle({
    'entry.mjs': [
      'import{a,b as B}from"./x.mjs"',
      "import {\r\n  c\r\n  ,\r\n  d as\r\n    D,\r\n} from './x.mjs'\r\n",
      'export const sum = a + B + c + D',
      'export function run() { return { sum, parts: [a, B, c, D], re: /export default|import\\(/.test("x"), q: a / B / c } }',
      'export{sum as total}',
    ].join('\n'),
    'x.mjs': 'export const a = 1\r\nexport const b = 2\r\nexport const c = 3, d = 4\r\n',
  }, 'entry.mjs');
  assert.equal(r.bundleOut, r.nativeOut);
  assert.deepEqual(r.bundleKeys, r.nativeKeys);
  assert.deepEqual(r.bundleKeys, ['run', 'sum', 'total']);
});

test('bundle: export declarations end where the statement ends (ASI) — following locals are not exported', async () => {
  const r = await nativeVsBundle({
    'entry.mjs': [
      'export const a = 1',
      'let hidden = 2, alsoHidden = 3',
      'export const f = () => {',
      '  return hidden',
      '}',
      'var legacyLocal = 4, another = 5',
      'export const g = function () { return alsoHidden }',
      'const tail = [legacyLocal, another]',
      'export let z = a +',
      '  1, y = z *',
      '  2',
      'export function run() { return { a, f: f(), g: g(), tail, z, y } }',
    ].join('\n'),
  }, 'entry.mjs');
  assert.equal(r.bundleOut, r.nativeOut);
  assert.deepEqual(r.bundleKeys, r.nativeKeys);
  assert.deepEqual(r.bundleKeys, ['a', 'f', 'g', 'run', 'y', 'z']);
});

test('bundle: a module that throws is not half-initialised silently; the error is rethrown on every require', async () => {
  const tree = await writeTree({
    'entry.mjs': "import { ok } from './boom.mjs';\nexport const v = ok;\n",
    'boom.mjs': "export const ok = 1;\nthrow new Error('boom at load');\n",
  });
  try {
    const r = await bundle({ entry: tree.file('entry.mjs'), globalName: '__fx' });
    assert.throws(() => evalBundle(r.js), /boom at load/);
  } finally {
    await tree.cleanup();
  }
});

test('bundle: reading an uninitialised const across a cycle throws (TDZ), exactly like native ESM', async () => {
  const tree = await writeTree({
    'entry.mjs': "import { early } from './b.mjs';\nexport const LATE = 'late';\nexport const seen = early;\n",
    'b.mjs': "import { LATE } from './entry.mjs';\nexport const early = LATE + '!';\n",
  });
  try {
    await assert.rejects(import(pathToFileURL(tree.file('entry.mjs')).href), ReferenceError);
    const r = await bundle({ entry: tree.file('entry.mjs'), globalName: '__fx' });
    assert.throws(() => evalBundle(r.js), (err) => err.name === 'ReferenceError');
  } finally {
    await tree.cleanup();
  }
});

test('bundle: importing a name that only exists as a local (not exported) is a build error', async () => {
  const tree = await writeTree({
    'entry.mjs': "import { secret } from './dep.mjs';\nexport const v = secret;\n",
    'dep.mjs': 'const secret = 1;\nexport const open = secret;\n',
  });
  try {
    await assert.rejects(bundle({ entry: tree.file('entry.mjs') }), /entry\.mjs:1: '\.\/dep\.mjs' does not export 'secret'/);
  } finally {
    await tree.cleanup();
  }
});

test('bundle: strict-mode semantics are kept inside modules', async () => {
  const r = await nativeVsBundle({
    'entry.mjs': [
      'function self() { return this === undefined; }',
      'export function run() {',
      '  let threw = false;',
      '  try { undeclaredVariable = 1; } catch (e) { threw = e instanceof ReferenceError; }',
      '  return { strictThis: self(), threw, topThis: typeof topLevelThis };',
      '}',
      'const topLevelThis = this;',
    ].join('\n'),
  }, 'entry.mjs');
  assert.equal(r.bundleOut, r.nativeOut);
  assert.equal(r.bundleOut, JSON.stringify({ strictThis: true, threw: true, topThis: 'undefined' }));
});
