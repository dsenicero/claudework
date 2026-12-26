#!/usr/bin/env node
// GRIDIRON LAB — zero-dependency build.
//
//   node scripts/build.mjs [--entry src/ui/main.js] [--template src/ui/index.template.html]
//                          [--css src/ui/styles.css] [--out dist/index.html --out index.html]
//                          [--extra id=path/to/entry.js] [--no-minify] [--quiet]
//
// What it does
//   1. Resolves the static import graph of relative ES modules starting at the entry.
//   2. Emits ONE classic script (works from file://, no type="module") in which every module is a function
//      registered in a tiny module registry and evaluated once, in the same order native ESM would use.
//   3. Inlines the script and the stylesheet into the HTML template and writes dist/index.html + ./index.html.
//
// Stylesheets: src/ui/styles.css first, then every src/ui/styles/*.css sorted by file name (per-feature CSS,
//   docs/UI_GUIDE.md section 9). Passing --css replaces that whole list with exactly the files given.
// Output: with no --out the build writes dist/index.html AND ./index.html. With one or more --out flags it writes
//   ONLY those files (e.g. `--out /tmp/gl-film/index.html` for a private build that clobbers nobody).
// Workers: every src/ui/<name>.worker.js joins the SAME module registry as the app (one copy of the engine in the
//   file, not one per worker). The HTML carries an empty <script type="text/plain" id="gl-worker-<name>"> placeholder;
//   at start-up the bundle gives that element a `textContent` that is "self.__GL_ENTRY='<id>';" + the text of the
//   main inline script, so `new Worker(URL.createObjectURL(new Blob([el.textContent])))` keeps working unchanged
//   (src/ui/batchClient.js). Inside a worker (no `document`, self.__GL_ENTRY set) the bundle evaluates only that
//   worker's entry module; UI modules are defined but never run there.
// Minify: on by default for the CLI (`--no-minify` turns it off). Only comments and insignificant white space are
//   removed, guided by the tokenizer below, and every minified module is re-tokenized and compared token by token
//   with its source (minifyJs); a module that does not round-trip is emitted unminified with a warning.
//
// Supported module syntax (the contract in docs/ARCHITECTURE.md §0.5):
//   import { a, b as c } from './x.js';      import './side-effect.js';      (multi-line lists are fine)
//   export function / async function / function* / class / const / let / var
//   export { a, b as c };                    export { a, b as c } from './y.js';
// Anything else (default exports, export *, import * as, dynamic import(), import.meta, bare specifiers,
// top-level await) FAILS LOUDLY with file:line.
//
// How bindings are linked
//   * Normal case — the exporting module has finished evaluating and the binding is never reassigned:
//     the importer gets a plain local `const name = <exports>.name` (fast, exactly equivalent to ESM).
//   * Live case — the binding is `export let/var` (or otherwise reassigned), or importer and exporter are
//     in an import cycle: every reference to the imported name is rewritten to `<exports>.name`, which is
//     a getter onto the exporter's variable (true live binding, TDZ preserved).
//   The source is scanned by a real tokenizer, so the words import/export inside strings, template
//   literals, regex literals and comments are never touched. Every transformed module is syntax-checked
//   (node:vm) before it is emitted, so a bad rewrite can never slip silently into the bundle.

import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');

// ------------------------------------------------------------------------------------------------
// Errors
// ------------------------------------------------------------------------------------------------

function displayPath(file, root = REPO_ROOT) {
  if (!file) return '<unknown>';
  const rel = path.relative(root, file);
  const shown = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file;
  return shown.split(path.sep).join('/');
}

export class BuildError extends Error {
  constructor(reason, file, line) {
    super(`${displayPath(file)}:${line || 1}: ${reason}`);
    this.name = 'BuildError';
    this.reason = reason;
    this.file = file || null;
    this.line = line || 1;
  }
}

// ------------------------------------------------------------------------------------------------
// Tokenizer
// ------------------------------------------------------------------------------------------------

const PUNCTUATORS = new Set([
  '>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=',
  '^=', '<<', '>>', '**',
  '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '!', '~', '?', ':',
  '=', '.', '@',
]);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']);
// Keywords after which an expression (and therefore a regex literal or object literal) may start.
const EXPR_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else',
  'yield', 'await', 'extends', 'default',
]);
const BRACE_IS_OBJECT_AFTER = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'yield', 'await', 'default']);
const CONTROL_HEADS = new Set(['if', 'while', 'for', 'with']);
const RE_IDENT = /[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}]*/uy;
const RE_NUMBER = /0[xX][\da-fA-F_]+n?|0[oO][0-7_]+n?|0[bB][01_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?/y;
const RE_WS = /[ \t\r\v\f\u00a0\ufeff\u1680\u2000-\u200a\u202f\u205f\u3000]/;

/**
 * Tokenize JavaScript source well enough to tell code from strings / templates / regex / comments and to
 * track bracket nesting.
 * Token: { type:'id'|'num'|'str'|'tpl'|'regex'|'private'|'punct', value, start, end, line, nl, depth, enc, match? }
 *   nl    — a line terminator precedes this token
 *   depth — bracket nesting depth (an opener and its closer share the depth of the surrounding code)
 *   enc   — innermost enclosing opener: '(' | '[' | '{' | '${' | ''
 *   match — for brackets: index of the matching bracket token
 *   tpl tokens carry `open:true` when the chunk ends with `${` (an expression follows).
 * @returns {{ tokens: object[], comments: {start:number,end:number,line:number,kind:'line'|'block'}[] }}
 */
export function tokenize(src, file = '<source>') {
  const tokens = [];
  const comments = [];
  const stack = []; // { ch, idx, control?, block? }
  const n = src.length;
  let i = 0;
  let line = 1;
  let nl = false;
  let prev = null;

  const fail = (msg, atLine = line) => { throw new BuildError(msg, file, atLine); };
  const emit = (type, start, end, startLine) => {
    const tok = {
      type, value: src.slice(start, end), start, end, line: startLine, nl,
      depth: stack.length, enc: stack.length ? stack[stack.length - 1].ch : '',
    };
    tokens.push(tok);
    prev = tok;
    nl = false;
    return tok;
  };
  const regexAllowed = () => {
    if (!prev) return true;
    switch (prev.type) {
      case 'id': return EXPR_KEYWORDS.has(prev.value);
      case 'tpl': return prev.open === true;
      case 'punct':
        if (prev.value === ')') return prev.control === true;
        if (prev.value === '}') return prev.block === true;
        if (prev.value === ']' || prev.value === '++' || prev.value === '--') return false;
        return true;
      default: return false;
    }
  };
  const braceIsBlock = () => {
    if (!prev) return true;
    if (prev.type === 'id') return !BRACE_IS_OBJECT_AFTER.has(prev.value);
    if (prev.type === 'punct') return prev.value === ')' || prev.value === '=>' || prev.value === ';' || prev.value === '{' || prev.value === '}';
    return false;
  };
  // Scans a template chunk starting at `from` (just past the opening backtick or the `}` closing an
  // interpolation); `tokStart` is where the token text begins.
  const scanTemplate = (tokStart, from, startLine) => {
    let j = from;
    for (;;) {
      if (j >= n) fail('unterminated template literal', startLine);
      const c = src[j];
      if (c === '\\') { if (src[j + 1] === '\n') line++; j += 2; continue; }
      if (c === '\n') { line++; j++; continue; }
      if (c === '`') {
        j++;
        const tok = emit('tpl', tokStart, j, startLine);
        tok.open = false;
        return j;
      }
      if (c === '$' && src[j + 1] === '{') {
        j += 2;
        const tok = emit('tpl', tokStart, j, startLine);
        tok.open = true;
        stack.push({ ch: '${', idx: tokens.length - 1 });
        return j;
      }
      j++;
    }
  };

  if (src.startsWith('#!')) {
    let e = src.indexOf('\n');
    if (e < 0) e = n;
    comments.push({ start: 0, end: e, line: 1, kind: 'line' });
    i = e;
  }

  while (i < n) {
    const c = src[i];
    if (c === '\n' || c === '\u2028' || c === '\u2029') { line++; nl = true; i++; continue; }
    if (RE_WS.test(c)) { i++; continue; }
    const c2 = src[i + 1];

    if (c === '/' && c2 === '/') {
      let e = src.indexOf('\n', i);
      if (e < 0) e = n;
      comments.push({ start: i, end: e, line, kind: 'line' });
      i = e;
      continue;
    }
    if (c === '/' && c2 === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) fail('unterminated block comment');
      comments.push({ start: i, end: e + 2, line, kind: 'block' });
      for (let j = i; j < e; j++) if (src[j] === '\n') { line++; nl = true; }
      i = e + 2;
      continue;
    }

    if (c === '"' || c === "'") {
      const startLine = line;
      let j = i + 1;
      for (;;) {
        if (j >= n) fail('unterminated string literal', startLine);
        const d = src[j];
        if (d === '\\') {
          if (src[j + 1] === '\r' && src[j + 2] === '\n') { line++; j += 3; continue; }
          if (src[j + 1] === '\n') line++;
          j += 2;
          continue;
        }
        if (d === '\n') fail('unterminated string literal', startLine);
        if (d === c) { j++; break; }
        j++;
      }
      emit('str', i, j, startLine);
      i = j;
      continue;
    }

    if (c === '`') { i = scanTemplate(i, i + 1, line); continue; }

    if ((c >= '0' && c <= '9') || (c === '.' && c2 >= '0' && c2 <= '9')) {
      RE_NUMBER.lastIndex = i;
      const m = RE_NUMBER.exec(src);
      if (!m || m[0].length === 0) fail('malformed numeric literal');
      emit('num', i, i + m[0].length, line);
      i += m[0].length;
      continue;
    }

    RE_IDENT.lastIndex = i;
    const idm = RE_IDENT.exec(src);
    if (idm) {
      emit('id', i, i + idm[0].length, line);
      i += idm[0].length;
      continue;
    }
    if (c === '#') {
      RE_IDENT.lastIndex = i + 1;
      const pm = RE_IDENT.exec(src);
      if (!pm) fail("unexpected character '#'");
      emit('private', i, i + 1 + pm[0].length, line);
      i += 1 + pm[0].length;
      continue;
    }

    if (c === '/' && regexAllowed()) {
      const startLine = line;
      let j = i + 1;
      let inClass = false;
      for (;;) {
        if (j >= n || src[j] === '\n') fail('unterminated regular expression literal', startLine);
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) { j++; break; }
        j++;
      }
      RE_IDENT.lastIndex = j;
      const fm = RE_IDENT.exec(src);
      if (fm) j += fm[0].length;
      emit('regex', i, j, startLine);
      i = j;
      continue;
    }

    // Punctuators (longest match). `?.` followed by a digit is `?` then a number (`a?.5:b`).
    let p = null;
    for (let len = 4; len >= 1; len--) {
      const cand = src.substr(i, len);
      if (cand.length === len && PUNCTUATORS.has(cand)) { p = cand; break; }
    }
    if (p === '?.' && src[i + 2] >= '0' && src[i + 2] <= '9') p = '?';
    if (!p) fail(`unexpected character ${JSON.stringify(c)}`);

    if (p === '(' || p === '[' || p === '{') {
      const entry = { ch: p, idx: tokens.length };
      if (p === '(') {
        entry.control = !!prev && prev.type === 'id' && (CONTROL_HEADS.has(prev.value)
          || (prev.value === 'await' && tokens.length >= 2 && tokens[tokens.length - 2].value === 'for'));
      } else if (p === '{') {
        entry.block = braceIsBlock();
      }
      emit('punct', i, i + 1, line);
      stack.push(entry);
      i += 1;
      continue;
    }
    if (p === ')' || p === ']' || p === '}') {
      const top = stack[stack.length - 1];
      if (p === '}' && top && top.ch === '${') {
        stack.pop();
        i = scanTemplate(i, i + 1, line);
        continue;
      }
      const want = p === ')' ? '(' : p === ']' ? '[' : '{';
      if (!top || top.ch !== want) fail(`unbalanced '${p}'`);
      stack.pop();
      const tok = emit('punct', i, i + 1, line);
      tok.match = top.idx;
      tokens[top.idx].match = tokens.length - 1;
      if (p === ')') tok.control = top.control;
      if (p === '}') tok.block = top.block;
      i += 1;
      continue;
    }
    emit('punct', i, i + p.length, line);
    i += p.length;
  }

  if (stack.length) {
    const top = stack[stack.length - 1];
    fail(`unclosed '${top.ch}'`, tokens[top.idx].line);
  }
  return { tokens, comments };
}

const isP = (t, v) => !!t && t.type === 'punct' && t.value === v;
const isId = (t, v) => !!t && t.type === 'id' && (v === undefined || t.value === v);
const afterDot = (toks, k) => isP(toks[k - 1], '.') || isP(toks[k - 1], '?.');

const NON_ENDING_KEYWORDS = new Set([
  'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await',
  'extends', 'return', 'export', 'import', 'const', 'let', 'var', 'function', 'class', 'async', 'static', 'get', 'set',
]);
function canEndExpression(t) {
  if (!t) return false;
  switch (t.type) {
    case 'id': return !NON_ENDING_KEYWORDS.has(t.value);
    case 'num': case 'str': case 'regex': case 'private': return true;
    case 'tpl': return t.open !== true;
    default: return t.value === ')' || t.value === ']' || t.value === '}' || t.value === '++' || t.value === '--';
  }
}
/** True when a line break before `t` terminates the preceding expression (automatic semicolon insertion). */
function startsNewStatement(t) {
  if (t.type === 'id') return t.value !== 'in' && t.value !== 'instanceof';
  if (t.type === 'num' || t.type === 'str' || t.type === 'private') return true;
  return t.type === 'punct' && (t.value === '{' || t.value === '++' || t.value === '--');
}

// ------------------------------------------------------------------------------------------------
// Module analysis
// ------------------------------------------------------------------------------------------------

function stringValue(tok, file) {
  const raw = tok.value.slice(1, -1);
  if (raw.includes('\\')) throw new BuildError('escape sequences are not supported in module specifiers', file, tok.line);
  return raw;
}

/** Collects the names bound by the binding target starting at toks[j]; returns the index just past it. */
function bindingNames(toks, j, out, file) {
  const t = toks[j];
  if (!t) throw new BuildError('unexpected end of file in declaration', file, toks.length ? toks[toks.length - 1].line : 1);
  if (t.type === 'id') { out.push({ name: t.value, line: t.line }); return j + 1; }
  const skipDefault = (p, close, depth) => {
    while (p < close && !(isP(toks[p], ',') && toks[p].depth === depth)) p++;
    return p;
  };
  if (isP(t, '{')) {
    const close = t.match;
    const inner = t.depth + 1;
    let p = j + 1;
    while (p < close) {
      const e = toks[p];
      if (isP(e, ',')) { p++; continue; }
      if (isP(e, '...')) { p = bindingNames(toks, p + 1, out, file); continue; }
      const afterKey = isP(e, '[') ? e.match + 1 : p + 1;
      if (isP(toks[afterKey], ':')) {
        p = bindingNames(toks, afterKey + 1, out, file);
      } else {
        if (e.type !== 'id') throw new BuildError('unsupported destructuring pattern', file, e.line);
        out.push({ name: e.value, line: e.line });
        p = afterKey;
      }
      if (isP(toks[p], '=')) p = skipDefault(p, close, inner);
    }
    return close + 1;
  }
  if (isP(t, '[')) {
    const close = t.match;
    const inner = t.depth + 1;
    let p = j + 1;
    while (p < close) {
      const e = toks[p];
      if (isP(e, ',')) { p++; continue; }
      p = bindingNames(toks, isP(e, '...') ? p + 1 : p, out, file);
      if (isP(toks[p], '=')) p = skipDefault(p, close, inner);
    }
    return close + 1;
  }
  throw new BuildError(`unexpected token '${t.value}' in declaration`, file, t.line);
}

/** Parses `const|let|var a = 1, {b, c} = x` starting at the keyword; returns { names, end } (end = index past it). */
function parseDeclarators(toks, kwIndex, file) {
  const base = toks[kwIndex].depth;
  const names = [];
  let j = kwIndex + 1;
  for (;;) {
    j = bindingNames(toks, j, names, file);
    if (isP(toks[j], '=')) {
      j++;
      while (j < toks.length) {
        const u = toks[j];
        if (u.depth < base) break;
        if (u.depth === base) {
          if (isP(u, ',') || isP(u, ';')) break;
          if (u.nl && canEndExpression(toks[j - 1]) && startsNewStatement(u)) break;
        }
        j++;
      }
    }
    if (isP(toks[j], ',') && toks[j].depth === base) { j++; continue; }
    break;
  }
  return { names, end: j };
}

function atStatementStart(toks, k) {
  const p = toks[k - 1];
  if (!p) return true;
  if (isP(p, ';') || isP(p, '}')) return true;
  if (isId(p, 'export')) return true;
  if (isId(p, 'async')) return atStatementStart(toks, k - 1);
  return toks[k].nl && canEndExpression(p);
}

/** `name(...) {` directly inside braces is an object-literal / class method definition, not a reference. */
function isMethodDefinition(toks, k) {
  const t = toks[k];
  const open = toks[k + 1];
  if (t.enc !== '{' || !isP(open, '(')) return false;
  if (!isP(toks[open.match + 1], '{')) return false;
  const p = toks[k - 1];
  if (isId(p, 'function')) return false;
  if (isP(p, '*') && isId(toks[k - 2], 'function')) return false;
  return true;
}

/**
 * Static analysis of one module: its import/export statements, top-level declarations and the source
 * edits that strip module syntax (line count is preserved).
 */
export function analyzeModule(src, file = '<source>') {
  const { tokens: toks, comments } = tokenize(src, file);
  const fail = (msg, tok) => { throw new BuildError(msg, file, tok ? tok.line : 1); };
  const deps = [];       // { spec, line } in source order (imports and re-exports)
  const imports = [];    // { local, imported, spec, line }
  const exports = new Map(); // exported name -> { kind:'local', local, line } | { kind:'reexport', spec, imported, line }
  const decls = new Map();   // top-level local name -> 'function'|'class'|'const'|'let'|'var'
  const edits = [];      // { start, end } ranges of module syntax to blank out
  const skip = new Set(); // token indexes that belong to import/export statements

  const addExport = (name, info, tok) => {
    if (name === 'default') fail('default exports are not supported (use named exports)', tok);
    if (exports.has(name)) fail(`duplicate export '${name}'`, tok);
    exports.set(name, info);
  };
  const declare = (name, kind) => { if (!decls.has(name)) decls.set(name, kind); };
  const markSkip = (a, b) => { for (let q = a; q < b; q++) skip.add(q); };
  const expectFrom = (j, what) => {
    if (!isId(toks[j], 'from')) fail(`expected 'from' in ${what}`, toks[j] || toks[j - 1]);
    const s = toks[j + 1];
    if (!s || s.type !== 'str') fail(`expected a module specifier string in ${what}`, s || toks[j]);
    return s;
  };
  const endOfStatement = (j) => {
    // j = index just past the last meaningful token; swallow an optional `;`, reject import attributes.
    const t = toks[j];
    if (t && !t.nl && (isId(t, 'with') || isId(t, 'assert'))) fail('import attributes are not supported', t);
    return isP(t, ';') ? j + 1 : j;
  };
  const parseSpecifiers = (openIdx, what) => {
    const close = toks[openIdx].match;
    const list = [];
    let j = openIdx + 1;
    while (j < close) {
      const a = toks[j];
      if (isP(a, ',')) { j++; continue; }
      if (a.type === 'str') fail(`string-named ${what} specifiers are not supported`, a);
      if (a.type !== 'id') fail(`unexpected token '${a.value}' in ${what} list`, a);
      let b = a;
      j++;
      if (isId(toks[j], 'as') && j + 1 < close) {
        b = toks[j + 1];
        if (b.type === 'str') fail(`string-named ${what} specifiers are not supported`, b);
        if (b.type !== 'id') fail(`unexpected token '${b.value}' in ${what} list`, b);
        j += 2;
      }
      if (j < close && !isP(toks[j], ',')) fail(`unexpected token '${toks[j].value}' in ${what} list`, toks[j]);
      list.push({ first: a.value, second: b.value, tok: a });
    }
    return { list, close };
  };

  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.type !== 'id' || afterDot(toks, k)) continue;
    const next = toks[k + 1];

    if (t.value === 'import') {
      if (isP(next, '(')) {
        if (isMethodDefinition(toks, k)) continue;
        fail('dynamic import() is not supported', t);
      }
      if (isP(next, '.')) fail('import.meta is not supported in bundled modules', t);
      if (t.depth !== 0) {
        if (isP(next, ':')) continue; // { import: 1 }
        fail("'import' declarations are only allowed at the top level of a module", t);
      }
      let end;
      if (next && next.type === 'str') {
        deps.push({ spec: stringValue(next, file), line: t.line });
        end = endOfStatement(k + 2);
      } else if (isP(next, '{')) {
        const { list, close } = parseSpecifiers(k + 1, 'import');
        const s = expectFrom(close + 1, 'import declaration');
        const spec = stringValue(s, file);
        deps.push({ spec, line: t.line });
        for (const it of list) {
          if (it.first === 'default') fail('default imports are not supported (use named imports)', it.tok);
          imports.push({ imported: it.first, local: it.second, spec, line: it.tok.line });
        }
        end = endOfStatement(close + 3);
      } else if (isP(next, '*')) {
        fail("'import * as' namespace imports are not supported (use named imports)", t);
      } else if (isId(next)) {
        fail('default imports are not supported (use named imports)', t);
      } else {
        fail('unsupported import syntax', t);
      }
      edits.push({ start: t.start, end: toks[end - 1].end });
      markSkip(k, end);
      k = end - 1;
      continue;
    }

    if (t.value === 'export') {
      if (t.depth !== 0) {
        if (isP(next, ':') || isMethodDefinition(toks, k)) continue;
        fail("'export' declarations are only allowed at the top level of a module", t);
      }
      if (!next) fail('unexpected end of file after export', t);
      if (isId(next, 'default')) fail('default exports are not supported (use named exports)', t);
      if (isP(next, '*')) fail("'export *' is not supported (re-export names explicitly)", t);
      if (isP(next, '{')) {
        const { list, close } = parseSpecifiers(k + 1, 'export');
        let end;
        if (isId(toks[close + 1], 'from')) {
          const s = expectFrom(close + 1, 're-export');
          const spec = stringValue(s, file);
          deps.push({ spec, line: t.line });
          for (const it of list) {
            if (it.first === 'default') fail('re-exporting a default export is not supported', it.tok);
            addExport(it.second, { kind: 'reexport', spec, imported: it.first, line: it.tok.line }, it.tok);
          }
          end = endOfStatement(close + 3);
        } else {
          for (const it of list) addExport(it.second, { kind: 'local', local: it.first, line: it.tok.line }, it.tok);
          end = endOfStatement(close + 1);
        }
        edits.push({ start: t.start, end: toks[end - 1].end });
        markSkip(k, end);
        k = end - 1;
        continue;
      }
      // export <declaration>: strip the keyword, keep the declaration.
      let d = k + 1;
      if (isId(toks[d], 'async') && isId(toks[d + 1], 'function')) d++;
      const dt = toks[d];
      if (isId(dt, 'function') || isId(dt, 'class')) {
        let nameIdx = d + 1;
        if (isId(dt, 'function') && isP(toks[nameIdx], '*')) nameIdx++;
        const nameTok = toks[nameIdx];
        if (!isId(nameTok) || (dt.value === 'class' && (nameTok.value === 'extends'))) fail(`exported ${dt.value} must have a name`, t);
        addExport(nameTok.value, { kind: 'local', local: nameTok.value, line: t.line }, t);
        declare(nameTok.value, dt.value);
        skip.add(nameIdx);
      } else if (isId(dt, 'const') || isId(dt, 'let') || isId(dt, 'var')) {
        const { names } = parseDeclarators(toks, d, file);
        if (!names.length) fail('export declaration binds no names', t);
        for (const nm of names) {
          addExport(nm.name, { kind: 'local', local: nm.name, line: nm.line }, t);
          declare(nm.name, dt.value);
        }
      } else {
        fail(`unsupported export syntax near '${next.value}'`, t);
      }
      edits.push({ start: t.start, end: next.line === t.line ? next.start : t.end });
      continue;
    }

    // Top-level declarations (needed to validate `export { a }` and to classify bindings).
    if (t.depth === 0) {
      if ((t.value === 'const' || t.value === 'let' || t.value === 'var') && (isId(next) || isP(next, '{') || isP(next, '['))) {
        const prevTok = toks[k - 1];
        if (isId(prevTok, 'export')) continue; // already handled
        const { names } = parseDeclarators(toks, k, file);
        for (const nm of names) declare(nm.name, t.value);
      } else if ((t.value === 'function' || t.value === 'class') && atStatementStart(toks, k)) {
        let nameIdx = k + 1;
        if (t.value === 'function' && isP(toks[nameIdx], '*')) nameIdx++;
        if (isId(toks[nameIdx])) declare(toks[nameIdx].value, t.value);
      }
    }
  }

  const importLocals = new Map();
  for (const im of imports) {
    if (importLocals.has(im.local) || decls.has(im.local)) {
      throw new BuildError(`identifier '${im.local}' has already been declared`, file, im.line);
    }
    importLocals.set(im.local, im);
  }
  for (const [name, ex] of exports) {
    if (ex.kind === 'local' && !decls.has(ex.local) && !importLocals.has(ex.local)) {
      throw new BuildError(`export '${name}' refers to '${ex.local}', which is not declared at the top level of this module`, file, ex.line);
    }
  }

  // A binding is "reassigned" when it is let/var, or when a function/class name is ever assigned to.
  const reassigned = new Set();
  for (const [name, kind] of decls) if (kind === 'let' || kind === 'var') reassigned.add(name);
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.type !== 'id' || !decls.has(t.value) || reassigned.has(t.value) || decls.get(t.value) === 'const') continue;
    if (afterDot(toks, k)) continue;
    const nx = toks[k + 1];
    const pv = toks[k - 1];
    if ((nx && nx.type === 'punct' && (ASSIGN_OPS.has(nx.value) || nx.value === '++' || nx.value === '--'))
      || isP(pv, '++') || isP(pv, '--')) reassigned.add(t.value);
  }

  return { file, src, tokens: toks, comments, deps, imports, importLocals, exports, decls, edits, skip, reassigned };
}

// ------------------------------------------------------------------------------------------------
// Graph loading and linking
// ------------------------------------------------------------------------------------------------

async function isFile(p) {
  try { return (await stat(p)).isFile(); } catch { return false; }
}

async function loadGraph(entryFile, extraFiles = []) {
  const mods = new Map(); // abs file -> module record
  const order = [];       // post-order (dependencies first)
  const visit = async (file, from) => {
    if (mods.has(file)) return mods.get(file);
    let src;
    try {
      src = await readFile(file, 'utf8');
    } catch (err) {
      if (from) throw new BuildError(`cannot resolve '${from.spec}' (${displayPath(file)} not found)`, from.file, from.line);
      throw new BuildError(`entry module not found (${err.code || err.message})`, file, 1);
    }
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    const mod = analyzeModule(src, file);
    mod.resolved = new Map(); // spec -> abs file
    mods.set(file, mod);
    for (const dep of mod.deps) {
      if (!dep.spec.startsWith('./') && !dep.spec.startsWith('../')) {
        throw new BuildError(`unsupported module specifier '${dep.spec}' (only relative './' or '../' paths to .js files can be bundled)`, file, dep.line);
      }
      const target = path.resolve(path.dirname(file), dep.spec);
      if (!(await isFile(target))) {
        throw new BuildError(`cannot resolve '${dep.spec}' (${displayPath(target)} not found; specifiers need the exact file name incl. extension)`, file, dep.line);
      }
      mod.resolved.set(dep.spec, target);
      await visit(target, { file, spec: dep.spec, line: dep.line });
    }
    mod.id = order.length;
    order.push(mod);
    return mod;
  };
  const entry = await visit(entryFile, null);
  const extras = [];
  for (const f of extraFiles) extras.push(await visit(f, null));
  return { mods, order, entry, extras };
}

/** Tarjan strongly-connected components; sets mod.scc (an integer) on every module. */
function computeSccs(mods) {
  let index = 0;
  let sccCount = 0;
  const stack = [];
  const state = new Map(); // mod -> { index, low, onStack }
  const strong = (v) => {
    const sv = { index, low: index, onStack: true };
    index++;
    state.set(v, sv);
    stack.push(v);
    for (const target of v.resolved.values()) {
      const w = mods.get(target);
      const sw = state.get(w);
      if (!sw) {
        strong(w);
        sv.low = Math.min(sv.low, state.get(w).low);
      } else if (sw.onStack) {
        sv.low = Math.min(sv.low, sw.index);
      }
    }
    if (sv.low === sv.index) {
      let w;
      do {
        w = stack.pop();
        state.get(w).onStack = false;
        w.scc = sccCount;
      } while (w !== v);
      sccCount++;
    }
  };
  for (const m of mods.values()) if (!state.has(m)) strong(m);
}

/**
 * Follows `exportedName` of `mod` through re-export chains to the module that actually declares it.
 * @returns {{ mod, name, local, chain: object[] } | null}
 */
function resolveExport(mods, mod, exportedName, chain = []) {
  const ex = mod.exports.get(exportedName);
  if (!ex) return null;
  const nextChain = chain.concat(mod);
  if (nextChain.length > mods.size + 1) {
    throw new BuildError(`circular re-export of '${exportedName}'`, mod.file, ex.line);
  }
  if (ex.kind === 'reexport') {
    return resolveExport(mods, mods.get(mod.resolved.get(ex.spec)), ex.imported, nextChain);
  }
  const viaImport = mod.importLocals.get(ex.local);
  if (viaImport) {
    return resolveExport(mods, mods.get(mod.resolved.get(viaImport.spec)), viaImport.imported, nextChain);
  }
  return { mod, name: exportedName, local: ex.local, chain: nextChain };
}

const WRAP_PARAMS = '__gl_exports,__gl_require,__gl_peek';
const modVar = (id) => `__gl_m${id}`;

function applyEdits(src, edits) {
  const sorted = edits.slice().sort((a, b) => a.start - b.start);
  let out = '';
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) continue;
    out += src.slice(pos, e.start);
    out += e.text !== undefined ? e.text : src.slice(e.start, e.end).replace(/[^\n]/g, '');
    pos = e.end;
  }
  return out + src.slice(pos);
}

function syntaxCheck(code, file) {
  try {
    new vm.Script(code, { filename: file });
    return null;
  } catch (err) {
    const first = String(err && err.stack ? err.stack : '').split('\n')[0];
    const m = /:(\d+)$/.exec(first.trim());
    return { message: err && err.message ? err.message : String(err), line: m ? Number(m[1]) : 1 };
  }
}

/** Links one module: decides snapshot vs live for each import, rewrites live references, builds the prelude. */
function linkModule(mods, mod) {
  // 1. Resolve every imported name.
  const bindings = new Map(); // local -> { target, name, live, line }
  for (const im of mod.imports) {
    const direct = mods.get(mod.resolved.get(im.spec));
    const res = resolveExport(mods, direct, im.imported);
    if (!res) {
      throw new BuildError(`'${im.spec}' does not export '${im.imported}'`, mod.file, im.line);
    }
    const mutable = res.mod.reassigned.has(res.local);
    const cyclic = res.chain.some((m) => m.scc === mod.scc);
    bindings.set(im.local, { target: res.mod, name: res.name, mutable, cyclic, live: mutable || cyclic, line: im.line });
  }

  // 2. Candidate reference rewrites for live bindings.
  const toks = mod.tokens;
  const occurrences = new Map(); // local -> [{start,end,text}]
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.type !== 'id' || mod.skip.has(k)) continue;
    const b = bindings.get(t.value);
    if (!b || !b.live || afterDot(toks, k)) continue;
    const prev = toks[k - 1];
    const next = toks[k + 1];
    const ref = `${modVar(b.target.id)}.${b.name}`;
    let text = ref;
    if (t.enc === '{' && (isP(prev, '{') || isP(prev, ','))) {
      if (isP(next, ':')) continue;                       // property key  { name: ... }
      if (isP(next, ',') || isP(next, '}')) text = `${t.value}: ${ref}`; // shorthand property { name }
    }
    if (isMethodDefinition(toks, k)) continue;            // method name   { name() {...} }
    if (!occurrences.has(t.value)) occurrences.set(t.value, []);
    occurrences.get(t.value).push({ start: t.start, end: t.end, text });
  }

  // 3. Export getters.
  const getters = [];
  // Sorted by code unit, like the keys of a native module namespace object.
  const exportNames = [...mod.exports.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  for (const name of exportNames) {
    const ex = mod.exports.get(name);
    let expr;
    if (ex.kind === 'reexport' || mod.importLocals.has(ex.local)) {
      const res = resolveExport(mods, mod, name);
      if (!res) {
        const spec = ex.kind === 'reexport' ? ex.spec : mod.importLocals.get(ex.local).spec;
        const wanted = ex.kind === 'reexport' ? ex.imported : mod.importLocals.get(ex.local).imported;
        throw new BuildError(`'${spec}' does not export '${wanted}'`, mod.file, ex.line);
      }
      expr = `${modVar(res.mod.id)}.${res.name}`;
      mod.peeks.add(res.mod.id);
    } else {
      expr = ex.local;
    }
    getters.push(`${/^[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}]*$/u.test(name) ? name : JSON.stringify(name)}:()=>${expr}`);
  }

  const build = (liveNames) => {
    const peeks = new Set(mod.peeks);
    const snapshots = [];
    const edits = mod.edits.slice();
    for (const [local, b] of bindings) {
      peeks.add(b.target.id);
      if (liveNames.has(local)) {
        for (const occ of occurrences.get(local) || []) edits.push(occ);
      } else {
        snapshots.push(`${local}=${modVar(b.target.id)}.${b.name}`);
      }
    }
    let prelude = '"use strict";';
    if (getters.length) prelude += `__gl_def(__gl_exports,{${getters.join(',')}});`;
    const seen = new Set();
    for (const dep of mod.deps) {
      const depId = mods.get(mod.resolved.get(dep.spec)).id;
      if (seen.has(depId)) continue;
      seen.add(depId);
      prelude += `__gl_require(${depId});`;
    }
    if (peeks.size) prelude += `var ${[...peeks].sort((a, b) => a - b).map((id) => `${modVar(id)}=__gl_peek(${id})`).join(',')};`;
    if (snapshots.length) prelude += `const ${snapshots.join(',')};`;
    const body = applyEdits(mod.src, edits);
    return { prelude, body };
  };
  const check = (built) => syntaxCheck(`(function(${WRAP_PARAMS}){${built.prelude}${built.body}\n})`, mod.file);

  const wantLive = new Set([...bindings].filter(([, b]) => b.live).map(([local]) => local));
  let built = build(wantLive);
  let err = check(built);
  if (err) {
    // Either the source itself is invalid, or a live-binding rewrite hit a local that shadows the import.
    const plain = build(new Set());
    const plainErr = check(plain);
    if (plainErr) {
      let hint = '';
      if (/await is only valid/.test(plainErr.message)) hint = ' (top-level await is not supported)';
      throw new BuildError(`syntax error: ${plainErr.message}${hint}`, mod.file, plainErr.line);
    }
    const ok = new Set();
    for (const local of wantLive) {
      const soloErr = check(build(new Set([local])));
      if (!soloErr) { ok.add(local); continue; }
      const b = bindings.get(local);
      if (b.mutable) {
        throw new BuildError(
          `imported live binding '${local}' (declared with let/var or reassigned in ${displayPath(b.target.file)}) is shadowed by a local `
          + 'declaration (or used as a class field name); rename the local so the live binding can be linked',
          mod.file, soloErr.line);
      }
      // Cyclic but immutable: a snapshot is correct as long as the exporter initialised it first;
      // otherwise the getter throws a ReferenceError at load time (loud, never silently wrong).
      mod.warnings.push(`${displayPath(mod.file)}:${soloErr.line}: import '${local}' is shadowed by a local declaration inside an import cycle; linked as a load-time snapshot`);
    }
    built = build(ok);
    err = check(built);
    if (err) {
      built = plain;
      for (const local of wantLive) {
        if (bindings.get(local).mutable) {
          throw new BuildError(`could not link live binding '${local}': ${err.message}`, mod.file, err.line);
        }
      }
    }
  }
  return built;
}

const RUNTIME = [
  'var __gl_defs=[],__gl_mods=[];',
  'function __gl_peek(id){return(__gl_mods[id]||(__gl_mods[id]={e:{},s:0,x:null})).e;}',
  'function __gl_require(id){var e=__gl_peek(id),m=__gl_mods[id];'
    + 'if(m.s===0){m.s=1;try{var f=__gl_defs[id];f(e,__gl_require,__gl_peek);m.s=2;}catch(x){m.s=3;m.x=x;throw x;}}'
    + 'else if(m.s===3)throw m.x;return e;}',
  'function __gl_def(e,g){for(var k in g)Object.defineProperty(e,k,{enumerable:true,get:g[k]});}',
].join('\n');

/**
 * Removes blank lines and lines that hold nothing but a comment. Lines inside multi-line tokens
 * (template literals, strings with line continuations) are never touched.
 */
export function stripCommentLines(code, file = '<bundle>') {
  const { tokens, comments } = tokenize(code, file);
  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (offset) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  const lineCount = lineStarts.length;
  const keep = new Uint8Array(lineCount);     // 1 = line holds (part of) a token
  const drop = new Uint8Array(lineCount);     // 1 = line is covered by a whole-line comment
  for (const t of tokens) {
    const a = lineOf(t.start);
    const b = lineOf(t.end - 1);
    for (let l = a; l <= b; l++) keep[l] = 1;
  }
  const lineEnd = (l) => (l + 1 < lineCount ? lineStarts[l + 1] - 1 : code.length);
  for (const c of comments) {
    const a = lineOf(c.start);
    const b = lineOf(Math.max(c.start, c.end - 1));
    const before = code.slice(lineStarts[a], c.start);
    const after = code.slice(c.end, lineEnd(b));
    if (before.trim() === '' && after.trim() === '') for (let l = a; l <= b; l++) drop[l] = 1;
  }
  const out = [];
  for (let l = 0; l < lineCount; l++) {
    const text = code.slice(lineStarts[l], lineEnd(l));
    if (keep[l]) { out.push(text); continue; }
    if (drop[l] || text.trim() === '') continue;
    out.push(text);
  }
  return out.join('\n');
}

const SAFE_TIGHT = new Set(['(', ')', '[', ']', '{', '}', ',', ';']);

/**
 * Safe minifier: removes comments and insignificant white space, nothing else.
 *   - token text is copied verbatim (strings, template literals and regex literals are single tokens);
 *   - a gap that held a line terminator (also inside a block comment) becomes ONE newline, so automatic semicolon
 *     insertion sees exactly what it saw before;
 *   - any other gap that held white space or a comment becomes ONE space, or nothing when one of its neighbours is
 *     a bracket, comma or semicolon (those can never fuse with a neighbour into a different token).
 * The result is tokenized again and must give the same token sequence (type, text, line-break-before flag) as the
 * input; otherwise a BuildError is thrown and the caller keeps the original text.
 */
export function minifyJs(code, file = '<bundle>') {
  const { tokens } = tokenize(code, file);
  if (!tokens.length) return '';
  const tight = (t) => t.type === 'punct' && SAFE_TIGHT.has(t.value);
  const parts = [];
  let prev = null;
  for (const t of tokens) {
    if (prev) {
      if (t.nl) parts.push('\n');
      else if (t.start > prev.end && !tight(prev) && !tight(t)) parts.push(' ');
    }
    parts.push(t.value);
    prev = t;
  }
  const out = parts.join('');
  const again = tokenize(out, file).tokens;
  let same = again.length === tokens.length;
  for (let i = 0; same && i < tokens.length; i++) {
    const a = tokens[i];
    const b = again[i];
    // The first token's flag depends on leading blank lines / comments only, which cannot matter.
    if (a.type !== b.type || a.value !== b.value || (i > 0 && a.nl !== b.nl)) same = false;
  }
  if (!same) throw new BuildError('internal error: minified module does not tokenize like its source', file, 1);
  return out;
}

/** Removes CSS comments and insignificant leading / trailing white space and blank lines (strings are kept). */
export function minifyCss(css) {
  let out = '';
  let i = 0;
  const n = css.length;
  while (i < n) {
    const c = css[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && css[j] !== c) j += css[j] === '\\' ? 2 : 1;
      out += css.slice(i, Math.min(n, j + 1));
      i = j + 1;
    } else if (c === '/' && css[i + 1] === '*') {
      const e = css.indexOf('*/', i + 2);
      out += ' ';
      i = e < 0 ? n : e + 2;
    } else {
      out += c;
      i++;
    }
  }
  // Strings never span lines in valid CSS (a newline inside one needs a backslash, kept above), so trimming lines is safe
  // unless the line ends inside such a continued string: leave those lines alone.
  const lines = out.split('\n');
  const kept = [];
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    if (line.endsWith('\\') || (k > 0 && lines[k - 1].endsWith('\\'))) { kept.push(line); continue; }
    const t = line.trim();
    if (t) kept.push(t);
  }
  return kept.join('\n');
}

/** Name of the worker-global variable that selects which shared entry a worker evaluates. */
export const ENTRY_GLOBAL = '__GL_ENTRY';

/** Source text a worker runs for shared entry `id`, given the text of the main bundle. */
export function sharedEntrySource(id, mainJs) {
  return `self.${ENTRY_GLOBAL}=${JSON.stringify(id)};\n${mainJs}`;
}

// Runs in the page before the app entry: every shared entry gets a <script type="text/plain" id="..."> whose
// textContent is the worker source (computed on demand from the running inline script, so the file holds one copy).
const SHARE_RUNTIME = [
  'function __gl_share(x){',
  'if(typeof document==="undefined"||!document.currentScript||typeof document.getElementById!=="function")return;',
  'var s=document.currentScript,p=s.parentNode;',
  'Object.keys(x).forEach(function(id){',
  'var el=document.getElementById(id);',
  'if(!el){el=document.createElement("script");el.type="text/plain";el.id=id;if(p)p.insertBefore(el,s);}',
  `var get=function(){return "self.${ENTRY_GLOBAL}="+JSON.stringify(id)+";\\n"+s.textContent;};`,
  'try{Object.defineProperty(el,"textContent",{configurable:true,enumerable:true,get:get});}catch(e){try{el.textContent=get();}catch(e2){}}',
  '});}',
].join('');

/**
 * Bundle an ES-module graph into one classic script.
 * @param {object} opts
 * @param {string} opts.entry       entry module path (absolute, or relative to opts.root / the repo root)
 * @param {string} [opts.root]      base for relative paths and for the paths shown in the bundle
 * @param {boolean} [opts.minify]   remove comments and insignificant white space (minifyJs)
 * @param {string} [opts.globalName] when set, the bundle is `var <globalName> = <entry exports object>;`
 * @param {{id:string, entry:string}[]} [opts.sharedEntries]  further entry modules that join the same registry.
 *        The script evaluates `entry` as usual; run where there is no `document` and `self.__GL_ENTRY === id`
 *        (a Web Worker started from sharedEntrySource(id, js)) it evaluates that shared entry INSTEAD.
 * @returns {Promise<{ js:string, modules:{id:number,file:string,path:string,bytes:number,imports:string[]}[],
 *                     entry:string, bytes:number, warnings:string[],
 *                     shared:{id:string, entry:string, moduleId:number, modules:object[]}[] }>}
 */
export async function bundle({ entry, root = REPO_ROOT, minify = false, globalName = null, sharedEntries = [] } = {}) {
  if (!entry) throw new TypeError('bundle(): `entry` is required');
  if (globalName !== null && !/^[$_A-Za-z][$_A-Za-z0-9]*$/.test(globalName)) {
    throw new TypeError(`bundle(): invalid globalName ${JSON.stringify(globalName)}`);
  }
  const entryFile = path.resolve(root, entry);
  const sharedFiles = sharedEntries.map((e) => path.resolve(root, e.entry));
  const { mods, order, entry: entryMod, extras } = await loadGraph(entryFile, sharedFiles);
  computeSccs(mods);
  const warnings = [];
  const parts = [];
  const modules = [];
  for (const mod of order) {
    mod.peeks = new Set();
    mod.warnings = warnings;
  }
  for (const mod of order) {
    const { prelude, body } = linkModule(mods, mod);
    let code = body;
    if (minify) {
      try {
        code = minifyJs(code, mod.file);
      } catch (err) {
        if (!(err instanceof BuildError)) throw err;
        warnings.push(`${displayPath(mod.file)}: not minified (${err.reason})`);
      }
    }
    const shown = displayPath(mod.file, root);
    parts.push(`// ---- [${mod.id}] ${shown} ----\n__gl_defs[${mod.id}]=function(${WRAP_PARAMS}){${prelude}\n${code}\n};`);
    modules.push({
      id: mod.id,
      file: mod.file,
      path: shown,
      bytes: Buffer.byteLength(mod.src),
      imports: [...new Set(mod.deps.map((d) => displayPath(mod.resolved.get(d.spec), root)))],
    });
  }
  const head = globalName ? `var ${globalName}=(function(){` : '(function(){';
  // Modules reachable from each shared entry (for reporting and tests).
  const reach = (start) => {
    const seen = new Set();
    const walk = (m) => {
      if (seen.has(m.id)) return;
      seen.add(m.id);
      for (const target of m.resolved.values()) walk(mods.get(target));
    };
    walk(start);
    return modules.filter((m) => seen.has(m.id));
  };
  const shared = sharedEntries.map((e, i) => ({ id: e.id, entry: displayPath(sharedFiles[i], root), moduleId: extras[i].id, modules: reach(extras[i]) }));
  let tail = `return __gl_require(${entryMod.id});`;
  let runtime = RUNTIME;
  if (shared.length) {
    const table = `{${shared.map((e) => `${JSON.stringify(e.id)}:${e.moduleId}`).join(',')}}`;
    runtime += `\n${SHARE_RUNTIME}`;
    tail = `var __gl_x=${table};\n`
      + `var __gl_w=(typeof document==="undefined"&&typeof self!=="undefined"&&self)?self.${ENTRY_GLOBAL}:void 0;\n`
      + 'if(typeof __gl_w==="string"&&Object.prototype.hasOwnProperty.call(__gl_x,__gl_w))return __gl_require(__gl_x[__gl_w]);\n'
      + `__gl_share(__gl_x);\n${tail}`;
  }
  const js = `${head}\n"use strict";\n${runtime}\n${parts.join('\n')}\n${tail}\n})();\n`;
  const finalErr = syntaxCheck(js, '<bundle>');
  if (finalErr) throw new BuildError(`internal error: emitted bundle does not parse: ${finalErr.message}`, entryFile, 1);
  return { js, modules, entry: displayPath(entryFile, root), bytes: Buffer.byteLength(js), warnings, shared };
}

// ------------------------------------------------------------------------------------------------
// HTML assembly
// ------------------------------------------------------------------------------------------------

export const JS_SLOT = '/*__JS__*/';
export const CSS_SLOT = '/*__CSS__*/';
export const EXTRA_SLOT = '<!--__EXTRA_SCRIPTS__-->';

/** Makes JavaScript safe to place inside an inline <script> element. */
export function escapeInlineScript(js) {
  return js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
}

/** Makes CSS safe to place inside an inline <style> element. */
export function escapeInlineStyle(css) {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * Lists references that would make the page depend on the network: http(s) or protocol-relative
 * src/href/srcset/action attributes, CSS url()/@import, in markup and stylesheets (script bodies are
 * ignored — strings such as the SVG namespace URI are legitimate there).
 * @returns {string[]}
 */
export function findExternalRefs(html) {
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, (m) => m.slice(0, m.indexOf('>') + 1) + '</script>');
  const found = [];
  const patterns = [
    /\b(?:src|href|srcset|action|poster|data)\s*=\s*["']?\s*(?:https?:)?\/\/[^\s"'>]*/gi,
    /url\(\s*["']?\s*(?:https?:)?\/\/[^)]*\)/gi,
    /@import\s+[^;]+;/gi,
  ];
  for (const re of patterns) for (const m of markup.matchAll(re)) found.push(m[0]);
  return found;
}

const fmtBytes = (n) => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(2)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} kB` : `${n} B`);

/**
 * Build the self-contained HTML document.
 * @param {object} opts
 * @param {string} opts.entry                JS entry module
 * @param {string} opts.template             HTML template containing the CSS_SLOT and JS_SLOT markers
 * @param {string|string[]} [opts.css]       stylesheet file(s), concatenated in order
 * @param {string[]} [opts.outFiles]         files to write (none are written when empty/omitted)
 * @param {{id:string, entry:string}[]} [opts.extraScripts]  extra entry modules (Web Workers). They share the main
 *        script's module registry; the HTML only gets an empty `<script type="text/plain" id="..." data-gl-shared>`
 *        placeholder just before the main script, and the running page answers
 *        `document.getElementById(id).textContent` with the worker source, so
 *        `new Worker(URL.createObjectURL(new Blob([document.getElementById(id).textContent])))` works.
 * @param {boolean} [opts.minify]
 * @param {string} [opts.root]
 * @returns {Promise<{ html:string, js:string, css:string, modules:object[], bytes:number, jsBytes:number,
 *                     cssBytes:number, extra:{id:string,bytes:number,modules:object[],js:string}[], outFiles:string[],
 *                     warnings:string[] }>}  (extra[i].bytes = bytes the entry adds to the file; extra[i].js = the
 *                     source a worker runs for it)
 */
export async function buildHtml({ entry, template, css = [], outFiles = [], extraScripts = [], minify = false, root = REPO_ROOT } = {}) {
  if (!entry) throw new TypeError('buildHtml(): `entry` is required');
  if (!template) throw new TypeError('buildHtml(): `template` is required');
  const templateFile = path.resolve(root, template);
  let tpl;
  try {
    tpl = await readFile(templateFile, 'utf8');
  } catch (err) {
    throw new BuildError(`cannot read HTML template (${err.code || err.message})`, templateFile, 1);
  }
  const countOf = (needle) => tpl.split(needle).length - 1;
  if (countOf(JS_SLOT) !== 1) throw new BuildError(`template must contain exactly one ${JS_SLOT} slot (found ${countOf(JS_SLOT)})`, templateFile, 1);
  if (countOf(CSS_SLOT) > 1) throw new BuildError(`template must contain at most one ${CSS_SLOT} slot`, templateFile, 1);

  const cssFiles = (Array.isArray(css) ? css : [css]).filter(Boolean).map((f) => path.resolve(root, f));
  if (cssFiles.length && countOf(CSS_SLOT) !== 1) throw new BuildError(`template has no ${CSS_SLOT} slot for the stylesheet`, templateFile, 1);
  let cssText = '';
  for (const f of cssFiles) {
    try {
      cssText += (cssText ? '\n' : '') + (await readFile(f, 'utf8')).replace(/^\ufeff/, '');
    } catch (err) {
      throw new BuildError(`cannot read stylesheet (${err.code || err.message})`, f, 1);
    }
  }

  if (minify) cssText = minifyCss(cssText);
  const ids = new Set();
  for (const item of extraScripts) {
    if (!item || !/^[A-Za-z][\w:.-]*$/.test(item.id || '')) throw new TypeError(`buildHtml(): invalid extraScripts id ${JSON.stringify(item && item.id)}`);
    if (ids.has(item.id)) throw new TypeError(`buildHtml(): duplicate extraScripts id '${item.id}'`);
    ids.add(item.id);
  }
  const main = await bundle({ entry, root, minify, sharedEntries: extraScripts });
  const alone = extraScripts.length ? await bundle({ entry, root, minify }) : main;
  const warnings = main.warnings.slice();
  // What is inlined is the escaped text; a worker reads it back through textContent, so it runs the same text.
  const inlineJs = escapeInlineScript(main.js);
  const extra = [];
  let extraHtml = '';
  for (const sh of main.shared) {
    const placeholder = `<script type="text/plain" id="${sh.id}" data-gl-shared></script>\n`;
    const own = sh.modules.filter((m) => !alone.modules.some((a) => a.file === m.file));
    extra.push({
      id: sh.id, modules: sh.modules, ownModules: own.length,
      bytes: Buffer.byteLength(placeholder), js: sharedEntrySource(sh.id, inlineJs),
    });
    extraHtml += placeholder;
  }

  let html = tpl;
  if (extraHtml) {
    if (html.includes(EXTRA_SLOT)) {
      html = html.replace(EXTRA_SLOT, () => extraHtml);
    } else {
      const slotAt = html.indexOf(JS_SLOT);
      const tagAt = html.lastIndexOf('<script', slotAt);
      if (tagAt < 0) throw new BuildError(`the ${JS_SLOT} slot must be inside a <script> element`, templateFile, 1);
      html = html.slice(0, tagAt) + extraHtml + html.slice(tagAt);
    }
  } else {
    html = html.replace(EXTRA_SLOT, () => '');
  }
  html = html.replace(CSS_SLOT, () => escapeInlineStyle(cssText));
  html = html.replace(JS_SLOT, () => inlineJs);

  const external = findExternalRefs(html);
  if (external.length) {
    throw new BuildError(`output would reference external resources (must be fully self-contained): ${external.slice(0, 5).join(' | ')}`, templateFile, 1);
  }

  const written = [];
  for (const out of outFiles) {
    const outFile = path.resolve(root, out);
    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, html);
    written.push(outFile);
  }
  return {
    html, js: main.js, css: cssText, modules: main.modules, bytes: Buffer.byteLength(html), jsBytes: main.bytes,
    cssBytes: Buffer.byteLength(cssText), extra, outFiles: written, warnings, minify: !!minify,
    sharedBytes: main.bytes - alone.bytes,
  };
}

// ------------------------------------------------------------------------------------------------
// CLI
// ------------------------------------------------------------------------------------------------

export const DEFAULTS = Object.freeze({
  entry: 'src/ui/main.js',
  template: 'src/ui/index.template.html',
  css: 'src/ui/styles.css',
  outFiles: Object.freeze(['dist/index.html', 'index.html']),
  workerDir: 'src/ui',
  cssDir: 'src/ui/styles',
});

export function parseArgs(argv) {
  const opts = { entry: DEFAULTS.entry, template: DEFAULTS.template, css: [], outFiles: [], extraScripts: [], minify: true, quiet: false, help: false };
  const need = (i, flag) => {
    if (i >= argv.length) throw new TypeError(`${flag} needs a value`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--entry') opts.entry = need(++i, a);
    else if (a === '--template') opts.template = need(++i, a);
    else if (a === '--css') opts.css.push(need(++i, a));
    else if (a === '--out') opts.outFiles.push(need(++i, a));
    else if (a === '--extra') {
      const v = need(++i, a);
      const eq = v.indexOf('=');
      if (eq <= 0) throw new TypeError('--extra expects id=path/to/entry.js');
      opts.extraScripts.push({ id: v.slice(0, eq), entry: v.slice(eq + 1) });
    } else if (a === '--minify') opts.minify = true;
    else if (a === '--no-minify') opts.minify = false;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new TypeError(`unknown argument '${a}'`);
  }
  if (!opts.css.length) opts.css.push(DEFAULTS.css);
  if (!opts.outFiles.length) opts.outFiles.push(...DEFAULTS.outFiles);
  return opts;
}

/** `src/ui/<name>.worker.js` files are embedded automatically as `<script type="text/plain" id="gl-worker-<name>">`. */
export async function discoverWorkerEntries(root = REPO_ROOT, dir = DEFAULTS.workerDir) {
  let names;
  try { names = await readdir(path.resolve(root, dir)); } catch { return []; }
  return names.filter((f) => f.endsWith('.worker.js')).sort()
    .map((f) => ({ id: `gl-worker-${f.slice(0, -'.worker.js'.length)}`, entry: `${dir}/${f}` }));
}

/** Per-feature stylesheets: every `<dir>/*.css`, sorted by file name (so `_base.css` comes first). Paths are relative to root. */
export async function discoverFeatureStyles(root = REPO_ROOT, dir = DEFAULTS.cssDir) {
  let names;
  try { names = await readdir(path.resolve(root, dir)); } catch { return []; }
  return names.filter((f) => f.endsWith('.css')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((f) => `${dir}/${f}`);
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  // The default stylesheet is followed by the per-feature files; an explicit --css list is used exactly as given.
  if (!argv.includes('--css')) opts.css.push(...await discoverFeatureStyles());
  if (opts.help) {
    console.log('usage: node scripts/build.mjs [--entry file] [--template file] [--css file]... [--out file]... [--extra id=entry]... [--no-minify] [--quiet]');
    return null;
  }
  const have = new Set(opts.extraScripts.map((e) => e.id));
  // Worker auto-discovery belongs to the default app build only (custom --entry builds stay explicit).
  if (opts.entry === DEFAULTS.entry) {
    for (const w of await discoverWorkerEntries()) if (!have.has(w.id)) opts.extraScripts.push(w);
  }
  const result = await buildHtml(opts);
  if (!opts.quiet) {
    for (const w of result.warnings) console.warn(`warning: ${w}`);
    console.log(`bundle  ${opts.entry}: ${result.modules.length} module${result.modules.length === 1 ? '' : 's'}, ${fmtBytes(result.jsBytes)} JS${opts.minify ? ' (minified)' : ''}`);
    for (const e of result.extra) console.log(`extra   #${e.id}: ${e.modules.length} module${e.modules.length === 1 ? '' : 's'} (${e.ownModules} not in the app graph), shares the main script`);
    if (result.extra.length) console.log(`shared  ${fmtBytes(result.sharedBytes)} added to the main script for ${result.extra.length} extra entr${result.extra.length === 1 ? 'y' : 'ies'}`);
    console.log(`css     ${fmtBytes(result.cssBytes)} (${opts.css.length} file${opts.css.length === 1 ? '' : 's'})`);
    for (const f of result.outFiles) console.log(`wrote   ${displayPath(f)} (${fmtBytes(result.bytes)}, self-contained)`);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof BuildError || err instanceof TypeError ? `build failed: ${err.message}` : err);
    process.exit(1);
  });
}
