// generateVariations / applyOp / buildVariation: every variation is a real, legal PlayConfig that differs from the
// baseline, and each kind of change is the same edit the editor makes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlay, validatePlay, clonePlay } from '../../src/offense/playbuilder.js';
import { checkFormation } from '../../src/offense/legality.js';
import { applyDefense } from '../../src/defense/coverages.js';
import { runPlayLight } from '../../src/sim/engine.js';
import {
  generateVariations, applyOp, buildVariation, opId, opsCompatible, offenseSignature, isLegalVariant, VARIATION_KINDS, BUDGETS,
  normalizeCoverages, scenarioPlay, estimateOptimizer,
} from '../../src/analysis/optimizer.js';
import { setRouteParams, applyPresetRoute, setMotion, setProtectionScheme, moveRead, applyConceptHere } from '../../src/ui/features/offense/edits.js';
import { demoPlay, deepFreeze } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const offPlayer = (play, id) => play.offense.players.find((p) => p.id === id);

const FIXTURES = [
  ['the demo play (11, Trips Right, Dagger vs Cover 3)', () => demoPlay()],
  ['21 personnel I-form Flood vs 4-3 Cover 1', () => buildPlay({ formationId: 'i_form', personnel: '21', conceptId: 'flood', defense: { personnel: '43', coverageId: 'cover1' } })],
  ['a play with jet motion, left hash, red zone', () => buildPlay({ formationId: 'gun_2x2', conceptId: 'smash', motion: { playerId: 'H', type: 'jet' }, situation: { losX: 96, ballY: 'L', down: 3, distance: 6 }, defense: { coverageId: 'quarters_match' } })],
  ['12 personnel under centre, Y-Cross vs Tampa 2', () => buildPlay({ formationId: 'singleback_ace', personnel: '12', conceptId: 'y_cross', defense: { personnel: '43', coverageId: 'tampa2' } })],
];

for (const [name, make] of FIXTURES) {
  test(`every variation is legal and differs from the baseline: ${name}`, () => {
    const play = deepFreeze(make());
    assert.deepEqual(validatePlay(play), []);
    const baseSig = offenseSignature(play);
    const list = generateVariations(play, { depthDeltas: BUDGETS.deep.depthDeltas, splitDeltas: BUDGETS.deep.splitDeltas });
    assert.ok(list.length >= 30, `${list.length} variations`);
    const ids = new Set();
    const sigs = new Set([baseSig]);
    for (const v of list) {
      assert.deepEqual(validatePlay(v.play), [], `${v.id}: validatePlay`);
      assert.equal(checkFormation(v.play.offense.players, { ballY: v.play.situation.ballY }).legal, true, `${v.id}: legal formation and motion`);
      assert.ok(!ids.has(v.id), `${v.id}: unique id`);
      ids.add(v.id);
      const sig = offenseSignature(v.play);
      assert.ok(!sigs.has(sig), `${v.id}: differs from the baseline and from every other variation`);
      sigs.add(sig);
      assert.equal(v.ops.length, 1);
      assert.equal(v.id, opId(v.ops[0]));
      assert.ok(typeof v.label === 'string' && v.label.length > 8 && v.changes.length === 1);
      // only the offense (and the defense's reaction to its alignment) changed
      assert.deepEqual(v.play.situation, play.situation);
      assert.deepEqual(v.play.variance, play.variance);
      assert.equal(v.play.seed, play.seed);
      assert.equal(v.play.defense.coverageId, play.defense.coverageId);
      assert.deepEqual(applyDefense(clonePlay(v.play)).defense, v.play.defense, `${v.id}: the defense is aligned to the new offense`);
      assert.deepEqual(v.play.offense.players.map((p) => [p.id, p.attrs]), play.offense.players.map((p) => [p.id, p.attrs]), `${v.id}: same eleven players with the same ratings`);
      // the same ops rebuild the same play
      assert.deepEqual(buildVariation(play, v.ops).play, v.play);
    }
    const kinds = new Set(list.map((v) => v.kind));
    for (const k of ['concept', 'formation', 'route', 'depth', 'protection']) assert.ok(kinds.has(k), `has a ${k} variation`);
  });
}

test('every variation of the demo play simulates to the whistle', () => {
  const play = demoPlay();
  for (const v of generateVariations(play)) {
    const out = runPlayLight(v.play, 4242);
    assert.equal(typeof out.result.outcome, 'string', v.id);
    assert.ok(Number.isFinite(out.result.yards), v.id);
  }
});

test('generateVariations is deterministic, honours the kinds filter, and returns nothing for an invalid play', () => {
  const play = demoPlay();
  const a = generateVariations(play);
  assert.deepEqual(generateVariations(play).map((v) => v.id), a.map((v) => v.id));
  assert.deepEqual(generateVariations(play), a);
  for (const k of VARIATION_KINDS) {
    const only = generateVariations(play, { kinds: [k.id] });
    assert.ok(only.length > 0, `${k.id}: at least one variation on the demo play`);
    assert.ok(only.every((v) => v.kind === k.id));
    assert.deepEqual(only.map((v) => v.id), a.filter((v) => v.kind === k.id).map((v) => v.id));
  }
  const broken = clonePlay(play);
  broken.offense.players.pop();
  assert.deepEqual(generateVariations(broken), []);
  assert.deepEqual(generateVariations(null), []);
  assert.equal(estimateOptimizer(broken, {}).plays, 0);
  const est = estimateOptimizer(play, { budget: 'quick', coverages: ['cover1', 'cover3'] });
  assert.equal(est.scenarios, 2);
  assert.ok(est.variations > 30 && est.plays > est.variations * 4 * 2);
});

test('a motion is offered only when it is legal, and a play that has one is offered "no motion"', () => {
  const still = generateVariations(demoPlay(), { kinds: ['motion'] });
  assert.ok(still.length > 0 && still.every((v) => v.ops[0].to !== 'none'));
  for (const v of still) assert.equal(v.play.offense.players.filter((p) => p.motion).length, 1);
  const moving = buildPlay({ formationId: 'gun_2x2', conceptId: 'smash', motion: { playerId: 'H', type: 'jet' } });
  const list = generateVariations(moving, { kinds: ['motion'] });
  assert.deepEqual(list.map((v) => v.id), ['motion:H:none']);
  assert.equal(list[0].play.offense.players.filter((p) => p.motion).length, 0);
  assert.equal(applyOp(moving, { kind: 'motion', playerId: 'Z', to: 'jet' }), null, 'one motion at a time');
  assert.equal(applyOp(demoPlay(), { kind: 'motion', playerId: 'LT', to: 'jet' }), null, 'linemen do not motion');
});

test('each single change is the edit the editor makes', () => {
  const play = demoPlay();
  const same = (op, edit) => {
    const made = applyOp(play, op);
    assert.ok(made, opId(op));
    const draft = clonePlay(play);
    edit(draft);
    applyDefense(draft);
    assert.deepEqual(made.play, draft, opId(op));
  };
  same({ kind: 'depth', playerId: 'Z', delta: 2 }, (d) => setRouteParams(d, 'Z', { depth: offPlayer(play, 'Z').route.params.depth + 2 }));
  same({ kind: 'depth', playerId: 'RB', delta: 2 }, (d) => setRouteParams(d, 'RB', { depth: offPlayer(play, 'RB').route.params.depth + 2 }));
  same({ kind: 'route', playerId: 'Z', to: 'post' }, (d) => applyPresetRoute(d, 'Z', 'post', {}));
  same({ kind: 'motion', playerId: 'H', to: 'jet' }, (d) => setMotion(d, 'H', 'jet'));
  same({ kind: 'protection', to: 'max' }, (d) => setProtectionScheme(d, 'max'));
  same({ kind: 'read', from: 2, to: 0 }, (d) => moveRead(d, 2, 0));
  same({ kind: 'concept', to: 'mills' }, (d) => applyConceptHere(d, 'mills'));
});

test('applyOp: route depth, swap, split, formation, and the changes that do not apply', () => {
  const play = deepFreeze(demoPlay());
  const z = offPlayer(play, 'Z');
  const deeper = applyOp(play, { kind: 'depth', playerId: 'Z', delta: 4 });
  assert.equal(offPlayer(deeper.play, 'Z').route.params.depth, z.route.params.depth + 4);
  assert.equal(offPlayer(deeper.play, 'Z').route.name, z.route.name);
  assert.match(deeper.text, /^Z: dig 4 yd deeper \(15 yd to 19 yd\)$/);
  assert.equal(applyOp(play, { kind: 'depth', playerId: 'Z', delta: 0 }), null);
  assert.equal(applyOp(play, { kind: 'depth', playerId: 'LT', delta: 2 }), null, 'a lineman has no route');
  assert.equal(applyOp(play, { kind: 'depth', playerId: 'nobody', delta: 2 }), null);

  const swap = applyOp(play, { kind: 'route', playerId: 'Z', to: 'post' });
  assert.equal(offPlayer(swap.play, 'Z').route.name, 'post');
  assert.equal(offPlayer(swap.play, 'Z').role, 'route');
  assert.deepEqual(swap.play.offense.qb.progression, play.offense.qb.progression, 'he keeps his place in the progression');
  assert.equal(applyOp(play, { kind: 'route', playerId: 'Z', to: 'dig' }), null, 'already that route');
  assert.equal(applyOp(play, { kind: 'route', playerId: 'Z', to: 'no_such_route' }), null);
  const back = applyOp(play, { kind: 'route', playerId: 'RB', to: 'swing' });
  assert.equal(offPlayer(back.play, 'RB').role, offPlayer(play, 'RB').role, 'a check-release back still checks first');
  assert.equal(offPlayer(back.play, 'RB').route.releaseDelay, offPlayer(play, 'RB').route.releaseDelay);

  const wide = applyOp(play, { kind: 'split', playerId: 'X', delta: 2 });
  assert.equal(Math.abs(offPlayer(wide.play, 'X').align.dy), Math.abs(offPlayer(play, 'X').align.dy) + 2);
  assert.equal(Math.sign(offPlayer(wide.play, 'X').align.dy), Math.sign(offPlayer(play, 'X').align.dy));
  assert.equal(offPlayer(wide.play, 'X').route.name, offPlayer(play, 'X').route.name);
  assert.notDeepEqual(wide.play.defense.players.map((p) => p.align), play.defense.players.map((p) => p.align), 'the defense lines up on the new split');
  assert.equal(applyOp(play, { kind: 'split', playerId: 'QB', delta: 2 }), null);
  assert.equal(applyOp(play, { kind: 'split', playerId: 'X', delta: 60 }).play.offense.players.find((p) => p.id === 'X').align.dy <= 53.3, true);

  const form = applyOp(play, { kind: 'formation', to: 'gun_2x2' });
  assert.equal(form.play.offense.formationId, 'gun_2x2');
  assert.equal(form.play.offense.conceptId, play.offense.conceptId);
  assert.equal(form.play.offense.personnel, play.offense.personnel);
  const tuned = clonePlay(play);
  tuned.offense.qb.aggressiveness = 0.9;
  assert.equal(applyOp(tuned, { kind: 'formation', to: 'gun_2x2' }).play.offense.qb.aggressiveness, 0.9, "the quarterback's plan dials are kept");
  assert.equal(applyOp(play, { kind: 'formation', to: 'gun_trips_r' }), null, 'already that formation');
  assert.equal(applyOp(play, { kind: 'formation', to: 'i_form' }), null, '11 personnel does not fit the I');
  const noConcept = buildPlay({ conceptId: null });
  assert.equal(applyOp(noConcept, { kind: 'formation', to: 'gun_2x2' }), null, 'hand-built routes are never thrown away by a formation change');
  assert.equal(generateVariations(noConcept, { kinds: ['formation'] }).length, 0);

  assert.equal(applyOp(play, { kind: 'protection', to: play.offense.protection.scheme }), null);
  assert.equal(applyOp(play, { kind: 'protection', to: 'zone' }), null);
  assert.equal(applyOp(play, { kind: 'read', from: 0, to: 0 }), null);
  assert.equal(applyOp(play, { kind: 'read', from: 9, to: 0 }), null);
  assert.equal(applyOp(play, { kind: 'teleport' }), null);
  assert.equal(applyOp(null, { kind: 'protection', to: 'max' }), null);
});

test('a hand-shaped route keeps its shape when its depth changes', () => {
  const play = demoPlay();
  const z = offPlayer(play, 'Z');
  delete z.route.params; // what the editor does when a point is dragged
  z.route.name = 'custom';
  const made = applyOp(play, { kind: 'depth', playerId: 'Z', delta: -2 });
  assert.ok(made);
  const pts = offPlayer(made.play, 'Z').route.points;
  assert.deepEqual(pts.map((q) => q.dy), z.route.points.map((q) => q.dy));
  assert.deepEqual(pts.map((q) => q.dx), z.route.points.map((q) => Math.round((q.dx - 2) * 100) / 100));
  assert.equal(applyOp(play, { kind: 'route', playerId: 'Z', to: 'post' }), null, 'a custom route has no sibling');
  assert.deepEqual(validatePlay(made.play), []);
});

test('combinations: compatible changes combine in a canonical order; clashing ones do not', () => {
  const play = demoPlay();
  const a = { kind: 'depth', playerId: 'Z', delta: 2 };
  const b = { kind: 'protection', to: 'max' };
  const c = { kind: 'route', playerId: 'Z', to: 'post' };
  const d = { kind: 'concept', to: 'mills' };
  assert.equal(opsCompatible(a, b), true);
  assert.equal(opsCompatible(a, c), false, 'two changes to the same route');
  assert.equal(opsCompatible(d, a), false, 'a new concept rewrites the routes');
  assert.equal(opsCompatible(d, b), true);
  assert.equal(opsCompatible(d, { kind: 'formation', to: 'gun_2x2' }), false);
  assert.equal(opsCompatible({ kind: 'split', playerId: 'H', delta: 2 }, { kind: 'motion', playerId: 'H', to: 'jet' }), false);
  const ab = buildVariation(play, [a, b]);
  const ba = buildVariation(play, [b, a]);
  assert.equal(ab.kind, 'combo');
  assert.equal(ab.id, 'depth:Z:+2 + protection:max');
  assert.deepEqual(ba, ab);
  assert.equal(ab.changes.length, 2);
  assert.equal(offPlayer(ab.play, 'Z').route.params.depth, 17);
  assert.equal(ab.play.offense.protection.scheme, 'max');
  assert.deepEqual(validatePlay(ab.play), []);
  assert.equal(buildVariation(play, []), null);
  assert.equal(buildVariation(play, [a, { kind: 'protection', to: 'nope' }]), null);
});

test('a legal play never becomes an illegal one; an illegal sandbox baseline is not held to that', () => {
  const play = demoPlay();
  const illegal = clonePlay(play);
  offPlayer(illegal, 'X').align.dx = -4; // the split end steps off the line: only six men on it
  offPlayer(illegal, 'X').onLine = false;
  applyDefense(illegal);
  assert.equal(checkFormation(illegal.offense.players, { ballY: illegal.situation.ballY }).legal, false);
  assert.equal(isLegalVariant(illegal, true), false);
  illegal.offense.sandbox = true;
  assert.deepEqual(validatePlay(illegal), []);
  assert.equal(isLegalVariant(illegal, true), false);
  assert.equal(isLegalVariant(illegal, false), true);
  assert.ok(generateVariations(illegal, { kinds: ['protection'] }).length === 5, 'a sandbox play can still be varied');
});

test('opponent: the play\'s own call, one coverage, or a weighted mix', () => {
  const play = demoPlay();
  assert.deepEqual(normalizeCoverages(play, null).map((s) => [s.id, s.weight]), [[null, 1]]);
  assert.deepEqual(normalizeCoverages(play, []).map((s) => s.id), [null]);
  assert.deepEqual(normalizeCoverages(play, ['cover1', 'tampa2']).map((s) => [s.id, s.weight]), [['cover1', 0.5], ['tampa2', 0.5]]);
  assert.deepEqual(normalizeCoverages(play, [{ id: 'cover1', weight: 3 }, { id: 'tampa2', weight: 1 }, { id: 'cover1', weight: 0 }, { id: 'nope', weight: 5 }, 'cover1']).map((s) => [s.id, s.weight]), [['cover1', 0.8], ['tampa2', 0.2]]);
  const vs = scenarioPlay(play, 'tampa2');
  assert.equal(vs.defense.coverageId, 'tampa2');
  assert.deepEqual(vs.offense, play.offense);
  assert.deepEqual(validatePlay(vs), []);
  assert.deepEqual(scenarioPlay(play, null), play, 'the own call is the play exactly as it is');
});

test('module rules: named exports only, no randomness, no clock, no Node globals', () => {
  for (const f of ['optimizer.js', 'counterplay.js']) {
    const src = readFileSync(path.join(here, '..', '..', 'src', 'analysis', f), 'utf8');
    assert.ok(!/export\s+default|export\s+\*|import\s+\*\s+as|\bimport\s*\(|\bawait\b/.test(src), `${f}: module rules`);
    assert.ok(!/Math\.random|Date\.now|performance\.now|\bprocess\.|\brequire\(|\bBuffer\b|__dirname/.test(src), `${f}: no randomness, clock or Node globals`);
    for (const m of src.matchAll(/^import\s[^;]*?from\s+'([^']+)';/gm)) assert.ok(/^\.\.?\//.test(m[1]) && m[1].endsWith('.js') && !m[1].includes('/ui/'), `${f}: import ${m[1]}`);
  }
});
