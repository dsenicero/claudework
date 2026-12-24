import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, analyzeModule, BuildError, stripCommentLines } from '../../scripts/build.mjs';

const kinds = (src) => tokenize(src).tokens.map((t) => `${t.type}:${t.value}`);
const idents = (src) => tokenize(src).tokens.filter((t) => t.type === 'id').map((t) => t.value);

test('tokenize: strings, comments and templates hide keywords', () => {
  const src = [
    "const a = 'import x from \"y\"'; // export default 1",
    '/* import("z") */ const b = "export * from \'q\'";',
    'const c = `export ${a + `import ${b}`} default`;',
  ].join('\n');
  const ids = idents(src);
  assert.deepEqual(ids, ['const', 'a', 'const', 'b', 'const', 'c', 'a', 'b']);
  const { comments } = tokenize(src);
  assert.equal(comments.length, 2);
  assert.deepEqual(comments.map((c) => c.kind), ['line', 'block']);
});

test('tokenize: regex literal vs division', () => {
  assert.deepEqual(kinds('a / b / c'), ['id:a', 'punct:/', 'id:b', 'punct:/', 'id:c']);
  assert.deepEqual(kinds('x = /import\\s*\\(/g.test(s)').slice(2, 3), ['regex:/import\\s*\\(/g']);
  assert.deepEqual(kinds('(a + b) / 2 / c').filter((k) => k.startsWith('regex')), []);
  assert.deepEqual(kinds('arr[0] / 2 / c').filter((k) => k.startsWith('regex')), []);
  assert.deepEqual(kinds('if (x) /re/.test(y)').filter((k) => k.startsWith('regex')), ['regex:/re/']);
  assert.deepEqual(kinds('return /[/]export {/').filter((k) => k.startsWith('regex')), ['regex:/[/]export {/']);
  assert.deepEqual(kinds('i++ / 2 / j').filter((k) => k.startsWith('regex')), []);
  assert.deepEqual(kinds('`${a}` / 2 / b').filter((k) => k.startsWith('regex')), []);
  assert.deepEqual(kinds('x = {} / 2 / y').filter((k) => k.startsWith('regex')), []);
  assert.deepEqual(kinds('function f() {}\n/re/.test(s)').filter((k) => k.startsWith('regex')), ['regex:/re/']);
  assert.deepEqual(kinds('const f = (a) => /x/.test(a)').filter((k) => k.startsWith('regex')), ['regex:/x/']);
});

test('tokenize: template literals with nested braces and escapes', () => {
  const src = 'const t = `a ${ { b: `x${1}y` }.b } \\` \\${ c`; done';
  const toks = tokenize(src).tokens;
  assert.equal(toks.at(-1).value, 'done');
  assert.deepEqual(toks.filter((t) => t.type === 'tpl').map((t) => t.open), [true, true, false, false]);
});

test('tokenize: numbers, private names, punctuators, optional chaining', () => {
  assert.deepEqual(kinds('1_000.5e-3+0xFFn-.5'), ['num:1_000.5e-3', 'punct:+', 'num:0xFFn', 'punct:-', 'num:.5']);
  assert.deepEqual(kinds('a?.b ?? c?.5:d'), ['id:a', 'punct:?.', 'id:b', 'punct:??', 'id:c', 'punct:?', 'num:.5', 'punct::', 'id:d']);
  assert.deepEqual(kinds('this.#p >>>= 2'), ['id:this', 'punct:.', 'private:#p', 'punct:>>>=', 'num:2']);
  assert.deepEqual(kinds('a ||= b ** c'), ['id:a', 'punct:||=', 'id:b', 'punct:**', 'id:c']);
});

test('tokenize: line numbers, newline flags, depth and bracket matching', () => {
  const { tokens } = tokenize('a(\n  [b, {c}],\n  `x\ny`\n)\nd');
  const by = (v) => tokens.find((t) => t.value === v);
  assert.equal(by('a').line, 1);
  assert.equal(by('b').line, 2);
  assert.equal(by('d').line, 6);
  assert.equal(by('d').nl, true);
  assert.equal(by('b').nl, false);
  assert.equal(by('c').depth, 3);
  assert.equal(by('c').enc, '{');
  assert.equal(by('b').enc, '[');
  const open = tokens.findIndex((t) => t.value === '(');
  const close = tokens.findIndex((t) => t.value === ')');
  assert.equal(tokens[open].match, close);
  assert.equal(tokens[close].match, open);
});

test('tokenize: malformed input fails with file and line', () => {
  const cases = [
    ['const a = 1;\nconst s = "abc\n', 2, /unterminated string/],
    ['a;\nb;\n`never closed ${x}', 3, /unterminated template/],
    ['\n/* never closed', 2, /unterminated block comment/],
    ['x = /abc\n', 1, /unterminated regular expression/],
    ['f(\n  [1, 2\n);', 3, /unbalanced '\)'/],
    ['function f() {\n', 1, /unclosed '\{'/],
    ['a = 1 \u00a7 2', 1, /unexpected character/],
  ];
  for (const [src, line, re] of cases) {
    assert.throws(() => tokenize(src, '/x/file.js'), (err) => {
      assert.ok(err instanceof BuildError, `BuildError expected for ${JSON.stringify(src)}`);
      assert.equal(err.line, line, `line for ${JSON.stringify(src)}`);
      assert.equal(err.file, '/x/file.js');
      assert.match(err.message, re);
      assert.match(err.message, new RegExp(`file\\.js:${line}: `));
      return true;
    });
  }
});

test('tokenize: hashbang and unicode identifiers', () => {
  const { tokens, comments } = tokenize('#!/usr/bin/env node\nconst café = 1, $x_1 = 2;');
  assert.equal(comments.length, 1);
  assert.deepEqual(tokens.filter((t) => t.type === 'id').map((t) => t.value), ['const', 'café', '$x_1']);
});

test('analyzeModule: imports, exports, declarations and reassignment', () => {
  const m = analyzeModule([
    "import './fx.js';",
    'import {',
    '  a,',
    '  b as c,',
    "} from './x.js'",
    "export { d as e } from './y.js';",
    'export const k = 1, { m, n: [o = 2, ...p] } = c;',
    'export let live = 0;',
    'export function f() { live++; }',
    'export async function g() {}',
    'export function* h() {}',
    'export async function* ag() {}',
    'export class K {}',
    'function local() {}',
    'function swapped() {}',
    'swapped = null;',
    'var v = 1',
    'export { local, v as renamed, a as passthrough };',
  ].join('\n'), '/m.js');
  assert.deepEqual(m.deps.map((d) => [d.spec, d.line]), [['./fx.js', 1], ['./x.js', 2], ['./y.js', 6]]);
  assert.deepEqual(m.imports.map((i) => [i.imported, i.local, i.line]), [['a', 'a', 3], ['b', 'c', 4]]);
  assert.deepEqual([...m.exports.keys()].sort(),
    ['K', 'ag', 'e', 'f', 'g', 'h', 'k', 'live', 'local', 'm', 'o', 'p', 'passthrough', 'renamed'].sort());
  assert.deepEqual(m.exports.get('e'), { kind: 'reexport', spec: './y.js', imported: 'd', line: 6 });
  assert.equal(m.exports.get('renamed').local, 'v');
  assert.equal(m.decls.get('K'), 'class');
  assert.equal(m.decls.get('h'), 'function');
  assert.equal(m.decls.get('live'), 'let');
  assert.equal(m.decls.get('k'), 'const');
  assert.deepEqual([...m.reassigned].sort(), ['live', 'swapped', 'v']);
});

test('analyzeModule: keywords as property names and methods are not module syntax', () => {
  const m = analyzeModule([
    'const o = { import: 1, export: 2, import() { return 1; }, export() { return 2; } };',
    'class C { import() {} export() {} static export() {} }',
    'o.import; o.export; o?.import; C.export();',
  ].join('\n'), '/m.js');
  assert.equal(m.deps.length, 0);
  assert.equal(m.exports.size, 0);
});

test('stripCommentLines: only whole-line comments and blank lines go, multi-line tokens stay intact', () => {
  const src = [
    '// header',
    'const a = 1; // trailing stays',
    '',
    '  /* block',
    '     comment */',
    'const t = `line1',
    '',
    '// not a comment, inside a template',
    'line4`;',
    '/* inline */ const b = 2;',
    'const s = "x \\',
    '// still inside the string \\',
    'y";',
    '   ',
  ].join('\n');
  const out = stripCommentLines(src);
  assert.equal(out, [
    'const a = 1; // trailing stays',
    'const t = `line1',
    '',
    '// not a comment, inside a template',
    'line4`;',
    '/* inline */ const b = 2;',
    'const s = "x \\',
    '// still inside the string \\',
    'y";',
  ].join('\n'));
});
