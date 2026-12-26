// Phase 3 build plumbing: per-feature stylesheets, private --out builds, the embedded batch worker, smoke --file.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat, readdir } from 'node:fs/promises';
import { discoverFeatureStyles, discoverWorkerEntries, DEFAULTS, minifyCss, sharedEntrySource } from '../../scripts/build.mjs';
import { parseArgs as smokeArgs, DEFAULT_OUT_DIR, toUrl, discoverFeatureCheckFiles } from '../../scripts/smoke.mjs';
import { writeTree, REPO_ROOT } from './helpers.js';

const run = promisify(execFile);

test('discoverFeatureStyles: every *.css of the directory, sorted by name, _base first', async () => {
  const tree = await writeTree({ 'styles/whatif.css': '', 'styles/_base.css': '', 'styles/film.css': '', 'styles/notes.txt': '', 'styles/Zed.css': '' });
  try {
    assert.deepEqual(await discoverFeatureStyles(tree.dir, 'styles'), ['styles/Zed.css', 'styles/_base.css', 'styles/film.css', 'styles/whatif.css']);
    assert.deepEqual(await discoverFeatureStyles(tree.dir, 'missing'), []);
  } finally {
    await tree.cleanup();
  }
  const real = await discoverFeatureStyles();
  assert.equal(real[0], `${DEFAULTS.cssDir}/_base.css`);
  assert.deepEqual(real, real.slice().sort());
});

test('the app build: --out writes only that file, feature CSS follows styles.css, the batch worker is embedded', async () => {
  const tree = await writeTree({ 'keep.txt': '' });
  try {
    const mtime = async (f) => { try { return (await stat(path.join(REPO_ROOT, f))).mtimeMs; } catch { return null; } };
    const before = [await mtime('index.html'), await mtime('dist/index.html')];
    const out = tree.file('private/index.html');
    const { stdout } = await run(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build.mjs'), '--out', out], { cwd: REPO_ROOT });
    assert.match(stdout, /extra\s+#gl-worker-batch: \d+ modules \(1 not in the app graph\), shares the main script/);
    assert.match(stdout, /css\s+[\d.]+ kB \(\d+ files\)/);
    assert.equal((stdout.match(/^wrote /gm) || []).length, 1, 'exactly one file written');
    assert.deepEqual([await mtime('index.html'), await mtime('dist/index.html')], before, 'default outputs untouched');
    assert.deepEqual(await readdir(tree.file('private')), ['index.html']);

    const html = await readFile(out, 'utf8');
    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    const core = css.indexOf('--gl-bg:');
    const base = css.indexOf('.gl-chart__tip');
    assert.ok(core > 0 && base > core, 'styles.css first, then src/ui/styles/*.css');
    for (const f of await discoverFeatureStyles()) {
      const text = minifyCss(await readFile(path.join(REPO_ROOT, f), 'utf8')).trim();
      assert.ok(css.includes(text.slice(-60)), `${f} is inlined`);
    }

    // Both workers share the app's module registry: the file holds empty placeholders and ONE copy of the engine.
    assert.deepEqual(await discoverWorkerEntries(), [{ id: 'gl-worker-batch', entry: 'src/ui/batch.worker.js' }, { id: 'gl-worker-montecarlo', entry: 'src/ui/montecarlo.worker.js' }]);
    for (const id of ['gl-worker-batch', 'gl-worker-montecarlo']) {
      assert.ok(html.includes(`<script type="text/plain" id="${id}" data-gl-shared></script>`), `${id} placeholder present and empty`);
    }
    assert.equal(html.split('src/sim/engine.js ----').length - 1, 1, 'the engine is embedded exactly once');
    const all = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
    const mainJs = all[all.length - 1][2];
    // What a Blob worker executes: the entry selector + the main script text. It announces itself and installs a
    // message handler without touching any UI module (there is no document in this context).
    const posted = [];
    const self = { postMessage: (x) => posted.push(x), importScripts() {}, onmessage: null };
    const ctx = vm.createContext({ self, setTimeout, clearTimeout, console });
    vm.runInContext(sharedEntrySource('gl-worker-batch', mainJs), ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: 'ready' }]);
    assert.equal(typeof self.onmessage, 'function');
    self.onmessage({ data: { type: 'run', id: 1, play: null, opts: { n: 1 } } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(posted[1].type, 'error');
    assert.match(posted[1].message, /PlayConfig/);
  } finally {
    await tree.cleanup();
  }
});

test('smoke --file / --checks / --skip-core', () => {
  const d = smokeArgs([]);
  assert.equal(d.outDir, DEFAULT_OUT_DIR);
  assert.deepEqual(d.checkFiles, []);
  assert.equal(d.skipCore, false);
  const a = smokeArgs(['--file', '/tmp/gl-film/index.html', '--checks', 'tests/film/smoke.checks.mjs', '--skip-core', '--only', 'mobile']);
  assert.equal(a.url, toUrl('/tmp/gl-film/index.html'));
  assert.equal(a.outDir, path.resolve('/tmp/gl-film/test-results'), 'screenshots stay next to a private build');
  assert.deepEqual(a.checkFiles, [path.resolve('tests/film/smoke.checks.mjs')]);
  assert.equal(a.skipCore, true);
  assert.equal(smokeArgs(['--file', '/tmp/x/index.html', '--out', '/tmp/shots']).outDir, path.resolve('/tmp/shots'));
  assert.equal(smokeArgs(['--out', '/tmp/shots', '--file', '/tmp/x/index.html']).outDir, path.resolve('/tmp/shots'));
  assert.throws(() => smokeArgs(['--file']), TypeError);
});

test('smoke auto-discovers every feature check file (tests/<area>/smoke.checks.mjs), never the core file', () => {
  assert.equal(smokeArgs([]).skipFeatures, false);
  assert.equal(smokeArgs(['--skip-features']).skipFeatures, true);
  const files = discoverFeatureCheckFiles().map((f) => path.relative(REPO_ROOT, f).split(path.sep).join('/'));
  assert.deepEqual(files, [...files].sort(), 'sorted, so the run order is stable');
  assert.ok(!files.includes('tests/ui/smoke.checks.mjs'), 'tests/ui is the core file');
  for (const area of ['analysis-film', 'analysis-whatif', 'ui-defense', 'ui-lab', 'ui-offense', 'ui-overlays', 'ui-playbook', 'ui-players']) {
    assert.ok(files.includes(`tests/${area}/smoke.checks.mjs`), `${area} checks are picked up`);
  }
});
