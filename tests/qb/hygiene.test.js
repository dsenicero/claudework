// No omniscience, no hidden randomness: static checks on the quarterback's source, plus a behavioural check that the
// defence's hidden call cannot leak into a decision.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultPlay, quiet, stage, runQb, standardPicture, withProgression } from './helpers.js';
import * as qbBrain from '../../src/sim/qbBrain.js';
import * as qbEval from '../../src/sim/qbEval.js';

const FILES = ['qbBrain.js', 'qbEval.js'];
const read = (name) => readFileSync(fileURLToPath(new URL(`../../src/sim/${name}`, import.meta.url)), 'utf8');
/** Source without comments (the header comments explain what the module must NOT do, in those very words). */
function code(name) {
  return read(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

test('source: the quarterback never reads a defender\'s assignment, the coverage call, or defensive brain state', () => {
  for (const name of FILES) {
    const src = code(name);
    for (const [re, what] of [
      [/\.assignment\b/, 'a player\'s .assignment'],
      [/\bassignment\s*[:=(]/, 'assignment data'],
      [/coverageId|disguiseId|blitzId|pressureId/, 'the defensive call ids'],
      [/play\.defense|\.defense\b/, 'play.defense'],
      [/matchRules|coverageBrain|zones\.js|defense\//, 'defensive modules'],
      [/\.targetId\b.*(?:man|zone)/, 'man/zone targets'],
      [/\.(?:zone|landmark|technique|leverageRule|matchState|covering|manTarget)\b/, 'coverage internals'],
    ]) {
      const m = src.match(re);
      assert.equal(m, null, `${name} must not reference ${what}${m ? ` (found "${m[0]}")` : ''}`);
    }
    // defenders are seen only through perception.observe
    assert.match(src, /import \{[^}]*\bobserve\b[^}]*\} from '\.\/perception\.js'/, `${name} perceives through perception.observe`);
  }
});

test('source: determinism and layering - no Math.random / Date / performance, no position writes, named exports only', () => {
  for (const name of FILES) {
    const src = code(name);
    assert.equal(src.match(/Math\.random|Date\.now|new Date|performance\.|process\.|globalThis|window\./), null, `${name}: no wall clock / global randomness`);
    assert.equal(src.match(/export default/), null, `${name}: named exports only`);
    // players are moved by kinematics only: no writes to players[...].x / p.x of a world player
    assert.equal(src.match(/players\[[^\]]+\]\.(?:x|y|vx|vy)\s*[-+*]?=[^=]/), null, `${name}: never writes a player position`);
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    for (const imp of imports) assert.ok(!/ui\/|engine\.js|analysis\//.test(imp), `${name} imports ${imp}`);
  }
  assert.ok(!/qbBrain/.test(code('qbEval.js')), 'qbEval does not import the brain (acyclic)');
});

test('exports the engine and the analysis layer rely on', () => {
  for (const k of ['init', 'update', 'describeDecision', 'decisionLog', 'QB_DECISION_EVENTS']) assert.ok(k in qbBrain, `qbBrain.${k}`);
  for (const k of ['evaluateTarget', 'evaluateAllTargets', 'evaluateAll', 'laneObstruction', 'updateVision', 'windowThresholds', 'leadPoint']) {
    assert.equal(typeof qbEval[k], 'function', `qbEval.${k}`);
  }
  assert.equal(typeof qbBrain.describeDecision, 'function');
});

test('behaviour: scrambling the defence\'s hidden assignments (nobody moves) leaves the whole decision sequence unchanged', () => {
  const play = quiet(withProgression(defaultPlay(), ['Z', 'X', ['RB', 'checkdown']]));
  const run = (scramble) => {
    const w = stage(play, standardPicture({ MIKE: [5, -2] }));
    if (scramble) {
      const defs = w.players.filter((p) => p.team === 'D');
      const asg = defs.map((p) => p.assignment);
      defs.forEach((p, i) => { p.assignment = asg[(i + 5) % asg.length]; });
      w.play = JSON.parse(JSON.stringify(w.play));
      w.play.defense.coverageId = 'cover0_blitz';
      w.play.defense.disguiseId = 'quarters_shell';
      for (const d of w.play.defense.players) d.assignment = { type: 'blitz', gap: 'A', side: 'left' };
    }
    runQb(w, 5);
    return w.events.map((e) => `${e.tick} ${e.type} ${e.target || ''} ${e.text}`);
  };
  const a = run(false);
  const b = run(true);
  assert.ok(a.length > 4);
  assert.deepEqual(b, a);
});
