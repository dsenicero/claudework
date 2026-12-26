// The whole Phase-1 graph (core + offense + defense + sim) must survive the project's zero-dependency bundler and
// behave byte-identically as a classic script in a bare JavaScript realm (no Node globals, no DOM): the proof that
// src/ uses no Node APIs and that the shipped index.html will simulate exactly what the tests simulate.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { bundle } from '../../scripts/build.mjs';
import { buildPlay, defaultPlay, validatePlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, 'fixtures', 'sim-entry.js');

const SPECS = [
  null, // the demo play
  { defense: { coverageId: 'tampa2' } },
  { defense: { coverageId: 'quarters_match' } },
  { formationId: 'gun_empty', conceptId: 'four_verticals', defense: { coverageId: 'cover0_blitz' } },
  { formationId: 'i_form', personnel: '21', conceptId: 'flood', defense: { personnel: '43', coverageId: 'cover3' }, situation: { ballY: 'L', losX: 88 } },
  { formationId: 'gun_bunch_l', conceptId: 'mesh', defense: { personnel: 'dime', coverageId: 'cover1' }, motion: { playerId: 'H', type: 'jet' } },
];

for (const minify of [false, true]) {
  test(`bundled simulator (${minify ? 'minified' : 'plain'}) builds and runs plays byte-identically to the native modules`, async () => {
    const result = await bundle({ entry: ENTRY, globalName: '__sim', minify });
    const context = vm.createContext({}); // nothing but the ECMAScript built-ins
    vm.runInContext(result.js, context, { filename: 'sim-bundle.js' });
    const lib = context.__sim;
    for (const name of ['buildPlay', 'defaultPlay', 'validatePlay', 'normalizePlay', 'runPlay', 'runPlayLight', 'createWorld', 'step', 'serialize', 'deserialize', 'interpolateFrame']) {
      assert.equal(typeof lib[name], 'function', `bundle does not export ${name}`);
    }
    for (const spec of SPECS) {
      const native = spec ? buildPlay(spec) : defaultPlay();
      const bundled = spec ? lib.buildPlay(JSON.parse(JSON.stringify(spec))) : lib.defaultPlay();
      const what = native.name;
      assert.equal(JSON.stringify(bundled), JSON.stringify(native), `${what}: PlayConfig differs`);
      assert.deepEqual(validatePlay(native), [], what);
      assert.equal(JSON.stringify(lib.validatePlay(bundled)), '[]', what);
      const a = JSON.stringify(runPlay(native, { seed: 4242, record: true }).recording);
      const b = lib.serialize(lib.runPlay(bundled, { seed: 4242, record: true }).recording);
      assert.ok(a === b, `${what}: bundled recording differs from the native one`);
    }
  });
}
