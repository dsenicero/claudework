// The defense modules must survive the project's zero-dependency bundler unchanged (classic-script output).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '../../scripts/build.mjs';
import { buildDefense, COVERAGE_IDS } from '../../src/defense/coverages.js';
import { FIXTURES } from './fixtures.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('bundled defense library produces the same defenses as the native modules', async () => {
  const result = await bundle({ entry: path.join(ROOT, 'src', 'defense', 'coverages.js'), globalName: '__def' });
  const context = vm.createContext({});
  vm.runInContext(result.js, context, { filename: 'defense-bundle.js' });
  const lib = context.__def;
  assert.equal(typeof lib.buildDefense, 'function');
  assert.equal(typeof lib.applyDefense, 'function');
  const off = FIXTURES.gunTripsRight();
  for (const cov of COVERAGE_IDS) {
    for (const pk of ['43', 'nickel', 'quarter']) {
      const cfg = { personnel: pk, coverageId: cov, disguiseId: 'cover2_shell' };
      const sit = { losX: 42, ballY: 29.75 };
      const native = JSON.stringify(buildDefense(cfg, off, sit));
      const bundled = JSON.stringify(lib.buildDefense(cfg, JSON.parse(JSON.stringify(off)), sit));
      assert.equal(bundled, native, `${cov}/${pk}`);
    }
  }
});
