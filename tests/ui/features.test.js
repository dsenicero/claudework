// src/ui/features/index.js: the registration contract the nine Phase 3 features rely on.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerFeatures, FEATURE_IDS } from '../../src/ui/features/index.js';

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'ui');
const src = readFileSync(path.join(UI, 'features', 'index.js'), 'utf8');
const region = (name) => {
  const m = new RegExp(`// ---- ${name} [^\\n]*\\n([\\s\\S]*?)// ---- end ${name}`).exec(src);
  assert.ok(m, `"${name}" region markers are intact`);
  return m[1].split('\n').map((l) => l.trim()).filter(Boolean);
};

test('twelve features, one reserved line each in the imports and the calls region', () => {
  assert.deepEqual([...FEATURE_IDS], ['film', 'overlays', 'players', 'lab', 'defense', 'offense', 'montecarlo', 'whatif', 'optimizer', 'conflict', 'playbook', 'help']);
  const imports = region('imports');
  const calls = region('calls');
  for (const id of FEATURE_IDS) {
    const imp = imports.filter((l) => l.includes(`'./${id}/index.js'`));
    const call = calls.filter((l) => l.includes(`add('${id}',`));
    assert.equal(imp.length, 1, `${id}: exactly one import line`);
    assert.equal(call.length, 1, `${id}: exactly one call line`);
    // A feature is either fully switched on or fully reserved (commented out) - never half.
    const live = !imp[0].startsWith('//');
    assert.equal(!call[0].startsWith('//'), live, `${id}: import and call lines must be enabled together`);
    if (live) assert.ok(existsSync(path.join(UI, 'features', id, 'index.js')), `${id}: src/ui/features/${id}/index.js exists`);
    const fn = /import \{ (\w+) \}/.exec(imp[0]);
    assert.ok(fn && call[0].includes(`${fn[1]})`), `${id}: the call uses the imported ${fn && fn[1]}`);
  }
  assert.equal(imports.length, FEATURE_IDS.length, 'no extra lines in the imports region');
  assert.equal(calls.length, FEATURE_IDS.length, 'no extra lines in the calls region');
});

test('registerFeatures never throws and reports what registered', () => {
  const out = registerFeatures({});
  assert.ok(Array.isArray(out.registered) && Array.isArray(out.errors));
  for (const id of out.registered) assert.ok(FEATURE_IDS.includes(id));
});

test('main.js wires registerFeatures after the core panels and before the layout; styles directory has its base file', () => {
  const main = readFileSync(path.join(UI, 'main.js'), 'utf8');
  const a = main.indexOf('registerCorePanels();');
  const b = main.indexOf('registerFeatures({');
  const c = main.indexOf('createLayout({');
  assert.ok(a > 0 && b > a && c > b);
  for (const key of ['store', 'actions', 'registerReducer', 'registerPanel', 'registerOverlay', 'onReady', 'renderer', 'layout', 'toast']) {
    assert.ok(new RegExp(`\\b${key}\\b`).test(main.slice(b, c)), `ctx.${key}`);
  }
  const styles = readdirSync(path.join(UI, 'styles'));
  assert.ok(styles.includes('_base.css'));
  for (const f of styles.filter((x) => x.endsWith('.css'))) {
    const css = readFileSync(path.join(UI, 'styles', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/@import|url\(\s*["']?(https?:)?\/\//.test(css), `${f}: no external assets`);
  }
});
