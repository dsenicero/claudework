// Offense designer - option lists, concept notes and route thumbnails (src/ui/features/offense/catalog.js), plus
// the module rules for every file of the feature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROUTE_IDS, getRouteTemplate } from '../../src/offense/routes.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { COVERAGE_IDS } from '../../src/defense/coverages.js';
import { DROP_DEPTH } from '../../src/sim/qbBrain.js';
import { clonePlay, validatePlay } from '../../src/offense/playbuilder.js';
import {
  CUT_OPTIONS, STEM_OPTIONS, AFTER_END_OPTIONS, OPTION_MODE_OPTIONS, ROLE_OPTIONS, PROTECTION_OPTIONS, DROP_OPTIONS,
  PROGRESSION_MODE_OPTIONS, READ_KIND_OPTIONS, QB_STYLE_SLIDERS, CONCEPT_NOTES, conceptNotes, conceptFit, routeShape,
  routeThumb, routeGroups, labelOf, docOf, THUMB_SIZE,
} from '../../src/ui/features/offense/catalog.js';
import {
  CUT_IDS, STEM_IDS, AFTER_END_IDS, ROLE_IDS, READ_KIND_IDS, PROTECTION_IDS, DROP_IDS, PROGRESSION_MODE_IDS, setQbPlan,
  setProtectionScheme,
} from '../../src/ui/features/offense/edits.js';
import { BASE } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const values = (list) => list.map((o) => o.value);

test('every option list matches the ids the edit helpers accept, with a label and an explanation', () => {
  const pairs = [[CUT_OPTIONS, CUT_IDS], [STEM_OPTIONS, STEM_IDS], [AFTER_END_OPTIONS, AFTER_END_IDS], [ROLE_OPTIONS, ROLE_IDS],
    [READ_KIND_OPTIONS, READ_KIND_IDS], [PROTECTION_OPTIONS, PROTECTION_IDS], [DROP_OPTIONS, DROP_IDS], [PROGRESSION_MODE_OPTIONS, PROGRESSION_MODE_IDS]];
  for (const [opts, ids] of pairs) {
    assert.deepEqual(values(opts).slice().sort(), ids.slice().sort());
    for (const o of opts) {
      assert.ok(o.label && !/_/.test(o.label), `label for ${o.value}`);
      assert.ok(o.doc && o.doc.length > 15, `doc for ${o.value}`);
    }
  }
  assert.deepEqual(values(OPTION_MODE_OPTIONS), ['off', 'template', 'either_way']);
  assert.equal(labelOf(CUT_OPTIONS, 'speed'), CUT_OPTIONS.find((c) => c.value === 'speed').label);
  assert.equal(docOf(CUT_OPTIONS, 'nope'), '');
});

test('drop depths shown to the user are the depths the quarterback model uses', () => {
  assert.deepEqual(values(DROP_OPTIONS).slice().sort(), Object.keys(DROP_DEPTH).sort());
  for (const d of DROP_OPTIONS) assert.equal(d.depth, DROP_DEPTH[d.value], d.value);
});

test('every protection call and drop in the lists is accepted by validatePlay', () => {
  for (const s of values(PROTECTION_OPTIONS)) {
    const p = clonePlay(BASE);
    setProtectionScheme(p, s);
    assert.deepEqual(validatePlay(p), [], s);
  }
  for (const d of values(DROP_OPTIONS)) {
    for (const m of values(PROGRESSION_MODE_OPTIONS)) {
      const p = clonePlay(BASE);
      setQbPlan(p, { dropType: d, progressionMode: m });
      assert.deepEqual(validatePlay(p), [], `${d} ${m}`);
    }
  }
});

test('quarterback style sliders name real qb fields inside their ranges', () => {
  for (const s of QB_STYLE_SLIDERS) {
    assert.ok(typeof BASE.offense.qb[s.key] === 'number', s.key);
    assert.ok(BASE.offense.qb[s.key] >= s.min && BASE.offense.qb[s.key] <= s.max, s.key);
    assert.ok(s.label && s.doc);
  }
});

test('concept notes cover all 16 concepts and name only real coverages', () => {
  assert.deepEqual(Object.keys(CONCEPT_NOTES).sort(), CONCEPT_IDS.slice().sort());
  for (const id of CONCEPT_IDS) {
    const n = conceptNotes(id);
    assert.ok(n.read.length > 20 && n.why.length > 20 && n.watch.length > 20, id);
    assert.ok(n.good.length >= 1 && n.tough.length >= 1, id);
    for (const c of n.good.concat(n.tough)) assert.ok(COVERAGE_IDS.indexOf(c) >= 0, `${id}: ${c}`);
    assert.equal(n.good.filter((c) => n.tough.indexOf(c) >= 0).length, 0, `${id}: a coverage is both good and tough`);
    assert.equal(conceptFit(id, n.good[0]), 'good');
    assert.equal(conceptFit(id, n.tough[0]), 'tough');
  }
  assert.equal(conceptNotes('nope'), null);
  assert.equal(conceptFit('nope', 'cover3'), 'neutral');
});

test('route library: all 36 routes, once each, in named groups, each with a drawable thumbnail', () => {
  const groups = routeGroups();
  const ids = groups.flatMap((g) => g.routes.map((r) => r.id));
  assert.equal(ids.length, 36);
  assert.deepEqual(ids.slice().sort(), ROUTE_IDS.slice().sort());
  for (const g of groups) assert.ok(g.label && g.routes.length > 0);
  const seen = new Set();
  for (const id of ids) {
    const t = routeThumb(id);
    assert.equal(t.size, THUMB_SIZE);
    assert.match(t.d, /^M[-\d. ]+( ?[LQC][-\d. ]+)+$/, id);
    assert.ok(!/NaN|Infinity/.test(t.d + t.arrow + t.alts.join('')), id);
    const nums = t.d.match(/-?\d+(\.\d+)?/g).map(Number);
    assert.ok(nums.every((n) => n >= 0 && n <= THUMB_SIZE), `${id} stays inside the box`);
    assert.equal(t.alts.length > 0, !!getRouteTemplate(id).hasOption, `${id}: dashed alternatives only for option routes`);
    seen.add(t.d);
  }
  assert.ok(seen.size >= 30, `thumbnails are distinct pictures (${seen.size})`);
});

test('routeShape draws hand-made routes and survives empty input', () => {
  const s = routeShape([{ dx: 10, dy: 0 }, { dx: 10, dy: 8 }], null, 56);
  assert.equal(s.size, 56);
  assert.ok(s.d.startsWith('M'));
  const e = routeShape([], null, 44);
  assert.ok(!/NaN/.test(e.d));
});

test('feature files obey the module rules (named exports only, no innerHTML, no engine import, no Node globals)', () => {
  const dir = path.join(ROOT, 'src', 'ui', 'features', 'offense');
  const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.deepEqual(files.slice().sort(), ['catalog.js', 'edits.js', 'index.js', 'legality.js', 'panel.js']);
  for (const f of files) {
    const src = readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/export\s+default/.test(src), `${f}: default export`);
    assert.ok(!/export\s+\*/.test(src), `${f}: export *`);
    assert.ok(!/import\s+\*/.test(src), `${f}: import *`);
    assert.ok(!/\bimport\s*\(/.test(src), `${f}: dynamic import`);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(src), `${f}: innerHTML`);
    assert.ok(!/sim\/engine\.js/.test(src), `${f}: imports the engine`);
    assert.ok(!/Math\.random|Date\.now/.test(src), `${f}: randomness / clock`);
    assert.ok(!/\b(process|require|__dirname|Buffer)\b\s*[.(\[]/.test(src), `${f}: Node global`);
  }
  for (const f of ['catalog.js', 'edits.js', 'legality.js']) {
    assert.ok(!/\b(document|window)\./.test(readFileSync(path.join(dir, f), 'utf8')), `${f} is DOM-free`);
  }
  const css = readFileSync(path.join(ROOT, 'src', 'ui', 'styles', 'offense.css'), 'utf8');
  const bad = css.split('\n').filter((l) => /^\s*[.#\[a-z]/i.test(l) && /\{/.test(l) && !/gl-offense/.test(l.split('{')[0]) && !/^\s+/.test(l));
  assert.deepEqual(bad, [], 'every rule is scoped under .gl-offense');
  assert.ok(!/#[0-9a-f]{3,6}\b/i.test(css), 'colours come from tokens');
});
