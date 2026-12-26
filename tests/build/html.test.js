import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  buildHtml, BuildError, escapeInlineScript, escapeInlineStyle, findExternalRefs, parseArgs, discoverWorkerEntries,
  sharedEntrySource, ENTRY_GLOBAL, minifyCss,
  DEFAULTS, JS_SLOT, CSS_SLOT, EXTRA_SLOT,
} from '../../scripts/build.mjs';
import { FIXTURES, REPO_ROOT, writeTree } from './helpers.js';

const run = promisify(execFile);
const APP_ENTRY = path.join(FIXTURES, 'app', 'entry.js');
const TEMPLATE = [
  '<!DOCTYPE html>', '<html><head><meta charset="utf-8"><title>t</title>', `<style>${CSS_SLOT}</style>`, '</head><body>',
  '<div id="app"></div>', `<script>${JS_SLOT}</script>`, '</body></html>', '',
].join('\n');
const CSS = ':root { --bg: #0b0f14; }\nbody::after { content: "$& $1 </style>"; }\n';

/** Extracts inline <script> bodies ({attrs, body}) from an HTML string the way an HTML parser would. */
function scripts(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => ({ attrs: m[1], body: m[2] }));
}

test('buildHtml: CSS and JS are inlined, nothing external is referenced, files are written', async () => {
  const tree = await writeTree({ 'tpl.html': TEMPLATE, 'app.css': CSS });
  try {
    const outA = tree.file('out/dist/index.html');
    const outB = tree.file('index.html');
    const r = await buildHtml({ entry: APP_ENTRY, template: tree.file('tpl.html'), css: tree.file('app.css'), outFiles: [outA, outB] });
    assert.deepEqual(r.outFiles, [outA, outB]);
    assert.equal(await readFile(outA, 'utf8'), r.html);
    assert.equal(await readFile(outB, 'utf8'), r.html);
    assert.equal(r.bytes, Buffer.byteLength(r.html));
    assert.equal(r.modules.length, 12);

    assert.ok(!r.html.includes(JS_SLOT) && !r.html.includes(CSS_SLOT));
    assert.ok(r.html.includes(':root { --bg: #0b0f14; }'), 'CSS is inline');
    assert.ok(r.html.includes('content: "$& $1 <\\/style>"'), '`$` patterns survive and </style is escaped');
    assert.ok(r.html.includes('__gl_require('), 'JS is inline');

    // No external URLs in any src/href, no <link>, no module scripts.
    assert.deepEqual(findExternalRefs(r.html), []);
    assert.doesNotMatch(r.html, /\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    assert.doesNotMatch(r.html, /<link\b/i);
    assert.doesNotMatch(r.html, /<script[^>]*\bsrc\s*=/i);
    assert.doesNotMatch(r.html, /type\s*=\s*["']?module/i);

    // Exactly one script element: `</script` inside the JS did not terminate it early.
    const found = scripts(r.html);
    assert.equal(found.length, 1);
    assert.ok(found[0].body.includes("'<\\/script><\\!-- <script> <\\/SCRIPT>'"));
    // The inlined script still runs and the escaped string has its original value.
    const ctx = vm.createContext({});
    vm.runInContext(found[0].body.replace('(function(){', 'var __fx=(function(){'), ctx);
    assert.equal(ctx.__fx.run().closingTag, '</script><!-- <script> </SCRIPT>');
  } finally {
    await tree.cleanup();
  }
});

test('buildHtml: extraScripts share the main script (one registry), the HTML only carries empty placeholders', async () => {
  const tree = await writeTree({
    'tpl.html': TEMPLATE,
    'tpl-slot.html': TEMPLATE.replace('<div id="app"></div>', `<div id="app"></div>\n${EXTRA_SLOT}<p>after</p>`),
    'worker.mjs': "import { helper } from './helper.mjs';\nglobalThis.__workerRan = helper('</script>');\n",
    'helper.mjs': 'globalThis.__helperLoads = (globalThis.__helperLoads || 0) + 1;\nexport function helper(s) { return `worker:${s}`; }\n',
    'main.mjs': "import { helper } from './helper.mjs';\nglobalThis.__mainRan = helper('main');\n",
  });
  try {
    const opts = {
      entry: tree.file('main.mjs'), css: [],
      extraScripts: [{ id: 'gl-worker-mc', entry: tree.file('worker.mjs') }, { id: 'second', entry: tree.file('helper.mjs') }],
    };
    const r = await buildHtml({ ...opts, template: tree.file('tpl.html') });
    const found = scripts(r.html);
    assert.equal(found.length, 3);
    assert.match(found[0].attrs, /type="text\/plain" id="gl-worker-mc" data-gl-shared/);
    assert.match(found[1].attrs, /type="text\/plain" id="second" data-gl-shared/);
    assert.equal(found[0].body, '', 'placeholder is empty: the worker source is not duplicated in the file');
    assert.equal(found[1].body, '');
    assert.equal(found[2].attrs, '');
    assert.equal(r.html.split('worker:${s}').length - 1, 1, 'the shared helper module appears once in the file');
    assert.equal(r.extra.length, 2);
    assert.equal(r.extra[0].id, 'gl-worker-mc');
    assert.equal(r.extra[0].modules.length, 2);
    assert.equal(r.extra[0].ownModules, 1);
    assert.ok(r.extra[0].bytes < 100);
    assert.deepEqual(r.outFiles, []);

    // In the page (a `document` exists) the main entry runs, the shared entries do not, and every placeholder
    // answers textContent with "self.__GL_ENTRY=<id>" + the text of the running script.
    const mainEl = { textContent: found[2].body, parentNode: null };
    const els = { 'gl-worker-mc': {}, second: {} };
    const page = vm.createContext({ document: { currentScript: mainEl, getElementById: (id) => els[id] || null } });
    vm.runInContext(found[2].body, page);
    assert.equal(page.__mainRan, 'worker:main');
    assert.equal(page.__workerRan, undefined);
    assert.equal(els['gl-worker-mc'].textContent, r.extra[0].js);
    assert.equal(els.second.textContent, r.extra[1].js);
    assert.equal(r.extra[0].js, sharedEntrySource('gl-worker-mc', found[2].body));

    // In a worker (no `document`, self.__GL_ENTRY set by the first line) ONLY that entry and its imports run.
    const self = {};
    const worker = vm.createContext({ self });
    vm.runInContext(els['gl-worker-mc'].textContent, worker);
    assert.equal(self[ENTRY_GLOBAL], 'gl-worker-mc');
    assert.equal(worker.__workerRan, 'worker:</script>');
    assert.equal(worker.__mainRan, undefined);
    assert.equal(worker.__helperLoads, 1);
    // An unknown entry name (or none) falls through to the main entry instead of running nothing.
    const stray = vm.createContext({ self: { [ENTRY_GLOBAL]: 'nope' } });
    vm.runInContext(found[2].body, stray);
    assert.equal(stray.__mainRan, 'worker:main');
    // A page whose placeholder is missing (hand-edited file) gets one created next to the main script.
    const made = [];
    const parent = { insertBefore: (el) => made.push(el) };
    const bare = vm.createContext({ document: {
      currentScript: { textContent: 'X', parentNode: parent }, getElementById: () => null, createElement: () => ({}),
    } });
    vm.runInContext(found[2].body, bare);
    assert.deepEqual(made.map((el) => [el.id, el.type]), [['gl-worker-mc', 'text/plain'], ['second', 'text/plain']]);
    assert.equal(made[0].textContent, sharedEntrySource('gl-worker-mc', 'X'));

    const slotted = await buildHtml({ ...opts, template: tree.file('tpl-slot.html') });
    assert.ok(!slotted.html.includes(EXTRA_SLOT));
    assert.ok(slotted.html.indexOf('id="gl-worker-mc"') < slotted.html.indexOf('<p>after</p>'));

    const none = await buildHtml({ entry: tree.file('main.mjs'), template: tree.file('tpl-slot.html') });
    assert.ok(!none.html.includes(EXTRA_SLOT));
    assert.equal(scripts(none.html).length, 1);

    await assert.rejects(buildHtml({ ...opts, template: tree.file('tpl.html'), extraScripts: [{ id: 'bad id"', entry: tree.file('worker.mjs') }] }), TypeError);
    await assert.rejects(buildHtml({
      ...opts, template: tree.file('tpl.html'),
      extraScripts: [{ id: 'a', entry: tree.file('worker.mjs') }, { id: 'a', entry: tree.file('worker.mjs') }],
    }), /duplicate extraScripts id/);
  } finally {
    await tree.cleanup();
  }
});

test('buildHtml: rejects templates / stylesheets that would need the network or lack slots', async () => {
  const tree = await writeTree({
    'ok.html': TEMPLATE,
    'cdn.html': TEMPLATE.replace('</head>', '<link rel="stylesheet" href="https://cdn.example.com/x.css"></head>'),
    'noslot.html': '<html><body><script></script></body></html>',
    'nocss.html': TEMPLATE.replace(CSS_SLOT, ''),
    'font.css': '@font-face { font-family: X; src: url("https://fonts.example.com/x.woff2"); }',
    'import.css': '@import "other.css";\nbody { color: red; }',
    'ok.css': 'body { background: url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>"); }',
    'main.mjs': "export const ns = 'http://www.w3.org/2000/svg';\n",
  });
  try {
    const entry = tree.file('main.mjs');
    await assert.rejects(buildHtml({ entry, template: tree.file('cdn.html') }), (e) => e instanceof BuildError && /external resources.*cdn\.example\.com/.test(e.message));
    await assert.rejects(buildHtml({ entry, template: tree.file('ok.html'), css: tree.file('font.css') }), /external resources/);
    await assert.rejects(buildHtml({ entry, template: tree.file('ok.html'), css: tree.file('import.css') }), /external resources/);
    await assert.rejects(buildHtml({ entry, template: tree.file('noslot.html') }), /exactly one \/\*__JS__\*\/ slot/);
    await assert.rejects(buildHtml({ entry, template: tree.file('nocss.html'), css: tree.file('ok.css') }), /no \/\*__CSS__\*\/ slot/);
    await assert.rejects(buildHtml({ entry, template: tree.file('missing.html') }), /cannot read HTML template/);
    await assert.rejects(buildHtml({ entry, template: tree.file('ok.html'), css: tree.file('missing.css') }), /cannot read stylesheet/);
    await assert.rejects(buildHtml({ entry }), TypeError);
    await assert.rejects(buildHtml({ template: tree.file('ok.html') }), TypeError);
    // URLs inside JS strings and data: URIs in CSS are fine.
    const ok = await buildHtml({ entry, template: tree.file('ok.html'), css: [tree.file('ok.css')] });
    assert.ok(ok.html.includes('http://www.w3.org/2000/svg'));
    // Multiple stylesheets are concatenated in order.
    const two = await buildHtml({ entry, template: tree.file('ok.html'), css: [tree.file('ok.css'), tree.file('ok.css')] });
    assert.equal(two.css.split('data:image').length - 1, 2);
  } finally {
    await tree.cleanup();
  }
});

test('escape helpers and findExternalRefs', () => {
  assert.equal(escapeInlineScript('a="</script>";b="</SCRIPT x>";c="<!--"'), 'a="<\\/script>";b="<\\/SCRIPT x>";c="<\\!--"');
  assert.equal(new Function(`return ${escapeInlineScript('"</script><!--"')}`)(), '</script><!--');
  assert.equal(escapeInlineStyle('a{content:"</style>"}'), 'a{content:"<\\/style>"}');
  assert.deepEqual(findExternalRefs('<a href="#x">x</a><img src="data:image/png;base64,AA"><script>var u="https://x.test/a.js"</script>'), []);
  assert.equal(findExternalRefs('<script src="https://x.test/a.js"></script>').length, 1);
  assert.equal(findExternalRefs('<img src=//x.test/a.png>').length, 1);
  assert.equal(findExternalRefs("<style>a{background:url( 'http://x.test/a.png' )}</style>").length, 1);
  assert.equal(findExternalRefs('<link href="http://x.test/a.css" rel=stylesheet>').length, 1);
});

test('parseArgs: defaults and flags', () => {
  const d = parseArgs([]);
  assert.equal(d.entry, DEFAULTS.entry);
  assert.equal(d.template, DEFAULTS.template);
  assert.deepEqual(d.css, [DEFAULTS.css]);
  assert.deepEqual(d.outFiles, ['dist/index.html', 'index.html']);
  assert.equal(d.minify, true, 'the CLI minifies by default (comments / white space only)');
  assert.equal(parseArgs(['--no-minify']).minify, false);
  const o = parseArgs(['--entry', 'a.js', '--template', 't.html', '--css', '1.css', '--css', '2.css', '--out', 'o.html', '--extra', 'w=src/w.js', '--no-minify', '--minify', '--quiet']);
  assert.deepEqual(o, {
    entry: 'a.js', template: 't.html', css: ['1.css', '2.css'], outFiles: ['o.html'],
    extraScripts: [{ id: 'w', entry: 'src/w.js' }], minify: true, quiet: true, help: false,
  });
  assert.throws(() => parseArgs(['--bogus']), TypeError);
  assert.throws(() => parseArgs(['--entry']), TypeError);
  assert.throws(() => parseArgs(['--extra', 'no-equals']), TypeError);
});

test('discoverWorkerEntries: finds *.worker.js files and derives stable ids', async () => {
  const tree = await writeTree({ 'ui/mc.worker.js': '', 'ui/batch.worker.js': '', 'ui/main.js': '', 'ui/worker.txt': '' });
  try {
    assert.deepEqual(await discoverWorkerEntries(tree.dir, 'ui'), [
      { id: 'gl-worker-batch', entry: 'ui/batch.worker.js' },
      { id: 'gl-worker-mc', entry: 'ui/mc.worker.js' },
    ]);
    assert.deepEqual(await discoverWorkerEntries(tree.dir, 'nope'), []);
  } finally {
    await tree.cleanup();
  }
});

test('CLI: builds to the requested files, prints size and module count, exits non-zero with file:line on errors', async () => {
  const tree = await writeTree({ 'tpl.html': TEMPLATE, 'app.css': CSS });
  try {
    const script = path.join(REPO_ROOT, 'scripts', 'build.mjs');
    const out = tree.file('built/index.html');
    const args = [script, '--entry', APP_ENTRY, '--template', tree.file('tpl.html'), '--css', tree.file('app.css'), '--out', out];
    const ok = await run(process.execPath, [...args, '--no-minify'], { cwd: tree.dir });
    assert.match(ok.stdout, /bundle\s+.*entry\.js: 12 modules, [\d.]+ kB JS/);
    assert.match(ok.stdout, /wrote\s+.*index\.html \([\d.]+ kB, self-contained\)/);
    const html = await readFile(out, 'utf8');
    assert.ok(html.includes('__gl_require('));

    const min = await run(process.execPath, [...args, '--quiet'], { cwd: tree.dir });
    assert.equal(min.stdout, '');
    const small = await readFile(out, 'utf8');
    assert.ok(small.length < html.length, 'minified by default');
    assert.ok(small.includes('content: "$& $1 <\\/style>"'), 'CSS strings survive the CSS minifier');

    const bad = [script, '--entry', path.join(FIXTURES, 'errors', 'default-export.js'), '--template', tree.file('tpl.html'), '--css', tree.file('app.css'), '--out', out];
    await assert.rejects(run(process.execPath, bad, { cwd: tree.dir }), (err) => {
      assert.equal(err.code, 1);
      assert.match(err.stderr, /build failed: tests\/build\/fixtures\/errors\/default-export\.js:3: default exports are not supported/);
      return true;
    });
  } finally {
    await tree.cleanup();
  }
});

test('minifyCss: comments and indentation go, strings and rules stay', () => {
  const css = [
    '/* header */', ':root {', '  --a: 1px; /* trailing */', '  --b: "/* not a comment */";', '}', '',
    '.x::after { content: \'a  /* b */  c\'; background: url("data:image/svg+xml,%3Csvg/%3E"); }', '   ', '@media (min-width: 10px) {', '\t.y { margin: 0 }', '}', '',
  ].join('\n');
  const out = minifyCss(css);
  assert.equal(out, [
    ':root {', '--a: 1px;', '--b: "/* not a comment */";', '}',
    '.x::after { content: \'a  /* b */  c\'; background: url("data:image/svg+xml,%3Csvg/%3E"); }', '@media (min-width: 10px) {', '.y { margin: 0 }', '}',
  ].join('\n'));
  assert.equal(minifyCss(out), out);
  assert.equal(minifyCss('a{b:c}/* open'), 'a{b:c}');
});
