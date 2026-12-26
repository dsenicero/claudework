// Static contract lint (docs/ARCHITECTURE.md section 0) over the simulation source: determinism (no wall clock, no
// Math.random), module conventions (named exports only, no namespace / dynamic imports, no Node or browser APIs) and
// the no-omniscience rule for the defensive and quarterback brains.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SIM_DIRS = ['src/core', 'src/sim', 'src/offense', 'src/defense', 'src/analysis'];

function listJs(dir) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  const out = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...listJs(path.join(dir, e.name)));
    else if (e.name.endsWith('.js')) out.push(path.join(dir, e.name));
  }
  return out.sort();
}

/** Source with comments blanked out (string and template contents are kept; line numbers are preserved). */
function stripComments(src) {
  let out = '';
  let i = 0;
  let mode = null; // null | "'" | '"' | '`'
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode) {
      out += c;
      if (c === '\\') { out += n === undefined ? '' : n; i += 2; continue; }
      if (c === mode) mode = null;
      i++;
    } else if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; }
      i += 2;
    } else {
      if (c === "'" || c === '"' || c === '`') mode = c;
      out += c;
      i++;
    }
  }
  return out;
}

const FILES = SIM_DIRS.flatMap(listJs).map((file) => ({ file, code: stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8')) }));

function scan(files, rules) {
  const hits = [];
  for (const { file, code } of files) {
    const lines = code.split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const [name, re] of rules) if (re.test(lines[i])) hits.push(`${file}:${i + 1} ${name}: ${lines[i].trim().slice(0, 100)}`);
    }
  }
  return hits;
}

test('the lint sees the Phase-1 simulation source', () => {
  for (const dir of ['src/core', 'src/sim', 'src/offense', 'src/defense']) {
    assert.ok(FILES.some((f) => f.file.startsWith(dir + path.sep)), `no files found in ${dir}`);
  }
  assert.ok(FILES.length >= 30);
  // the comment stripper keeps code and drops comments
  assert.equal(stripComments("a = 'x//y'; // Math.random()\n/* Date.now() */ b = 1;").trim(), "a = 'x//y'; \n b = 1;");
});

test('determinism: no wall clock and no unseeded randomness in simulation code', () => {
  const hits = scan(FILES, [
    ['Math.random', /\bMath\s*\.\s*random\b/],
    ['Date.now', /\bDate\s*\.\s*now\b/],
    ['performance.now', /\bperformance\s*\.\s*now\b/],
    ['new Date', /\bnew\s+Date\b/],
    ['crypto', /\bcrypto\s*\.\s*(getRandomValues|randomUUID)\b/],
    ['timer', /\b(setTimeout|setInterval|requestAnimationFrame|queueMicrotask)\s*\(/],
    ['locale-dependent', /\.(toLocaleString|toLocaleDateString|toLocaleTimeString|localeCompare)\s*\(/],
  ]);
  assert.deepEqual(hits, []);
});

test('module conventions: named exports only, static relative imports, no Node or browser APIs', () => {
  const hits = scan(FILES, [
    ['default export', /\bexport\s+default\b/],
    ['export *', /\bexport\s*\*/],
    ['import * as', /\bimport\s*\*/],
    ['dynamic import', /\bimport\s*\(/],
    ['require', /\brequire\s*\(/],
    ['top-level await', /^\s*(const|let|var)?\s*[\w$]*\s*=?\s*await\b/],
    ['async code', /\basync\s+function\b|\bawait\s/],
    ['Node API', /\b(process|Buffer|__dirname|__filename)\b\s*[.\[(]|\bglobal\s*\./],
    ['node: specifier', /from\s+['"]node:/],
    // the global objects only: a data property such as `report.window.t0` (a passing window) is not a browser API
    ['browser API', /(?<![.\w$])(window|document|navigator|localStorage|globalThis)\s*[.\[]/],
    ['console', /\bconsole\s*\./],
  ]);
  assert.deepEqual(hits, []);
  // every import is a relative path with an explicit .js file name
  const bad = [];
  for (const { file, code } of FILES) {
    const re = /\b(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/g;
    let m;
    while ((m = re.exec(code))) if (!/^\.{1,2}\/.+\.js$/.test(m[2])) bad.push(`${file}: ${m[2]}`);
    const bare = /^\s*import\s*(['"])([^'"]+)\1/gm;
    while ((m = bare.exec(code))) bad.push(`${file}: side-effect import ${m[2]}`);
  }
  assert.deepEqual(bad, []);
});

test('no omniscience: defensive and quarterback brains never read routes, hidden assignments or the QB\'s target', () => {
  const defensive = FILES.filter((f) => /src[\\/]sim[\\/](coverageBrain|matchRules|pursuit)\.js$/.test(f.file) || /src[\\/]defense[\\/]/.test(f.file));
  assert.ok(defensive.length >= 8);
  const defHits = scan(defensive, [
    ['offensive route', /\.route\b(?!R)/],
    ['route waypoints', /\.points\b.*\broute|\broute\w*\.points\b/],
    ['qb target', /\bqb\s*\.\s*(targetIdx|readTarget|readIdx|committed)\b/],
    ['throw target', /\bthrow\s*\.\s*(targetIdx|aimX|aimY|intendedX|intendedY)\b/],
    ['progression', /\.progression\b/],
    ['offense concept', /\.conceptId\b|\.protection\b/],
  ]);
  assert.deepEqual(defHits, []);
  // the quarterback knows his own play (progression, his receivers' routes) but never the defense's call
  const qb = FILES.filter((f) => /src[\\/]sim[\\/](qbBrain|qbEval)\.js$/.test(f.file));
  assert.equal(qb.length, 2);
  const qbHits = scan(qb, [
    ['defensive call', /\.(coverageId|disguiseId|frontId)\b/],
    ['defender assignment', /\.assignment\b/],
    ['play.defense', /\bplay\s*\.\s*defense\b/],
    ['defender brain', /\.brain\s*\.\s*(cov|match|lp)\b/],
  ]);
  assert.deepEqual(qbHits, []);
});

test('brains never write positions: only kinematics (and the documented contact resolvers / ball) assign x, y, vx, vy, heading', () => {
  const brains = FILES.filter((f) => /src[\\/]sim[\\/](routeRunner|coverageBrain|matchRules|qbBrain|qbEval|carrier|catch|perception|events|recording)\.js$/.test(f.file));
  assert.ok(brains.length >= 9);
  // assignments to a player-like receiver: p.x = / player.vy += / players[i].heading = ...
  const re = /\b(p|q|qb|player|rec|recv|def|d|r|c|carrier|runner|tgt|target|me|self|world\.players\[[^\]]+\]|players\[[^\]]+\])\s*\.\s*(x|y|vx|vy|heading|speed)\s*([-+*/]?=)(?!=)/;
  assert.deepEqual(scan(brains, [['position write', re]]), []);
});
