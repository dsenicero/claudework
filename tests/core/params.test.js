import test from 'node:test';
import assert from 'node:assert/strict';
import { PARAM_DEFS, PARAM_GROUPS, paramDef, defaultParams, clampParam, resolveParams, diffParams } from '../../src/core/params.js';

test('every definition is complete and self-consistent', () => {
  const seen = new Set();
  for (const d of PARAM_DEFS) {
    for (const f of ['key', 'label', 'group', 'doc']) assert.equal(typeof d[f], 'string', d.key + '.' + f);
    assert.ok(d.doc.length > 10);
    for (const f of ['min', 'max', 'step', 'default']) assert.ok(Number.isFinite(d[f]), d.key + '.' + f);
    assert.ok(d.min < d.max, d.key);
    assert.ok(d.step > 0 && d.step <= d.max - d.min, d.key);
    assert.ok(d.default >= d.min && d.default <= d.max, d.key);
    assert.ok(PARAM_GROUPS.includes(d.group), d.key + ' group ' + d.group);
    assert.ok(!seen.has(d.key), 'duplicate ' + d.key);
    seen.add(d.key);
    assert.equal(paramDef(d.key), d);
  }
  assert.equal(paramDef('nope'), undefined);
});

test('the SPEC section 15 tunables all exist', () => {
  const need = ['reactionTimeScale', 'accelScale', 'accelCurveExp', 'topSpeedScale', 'routeBreakPenalty', 'recognitionDelayScale',
    'defCommErrorRate', 'qbProcessingScale', 'ballVelocityScale', 'gravity', 'airDrag', 'pressureSensitivity',
    'catchDifficulty', 'tackleDifficulty', 'throwAccuracyScale', 'rushWinRateScale', 'blockStrengthScale',
    'fatigueEffect', 'varianceScale', 'perceptionHistorySec'];
  const d = defaultParams();
  for (const k of need) assert.ok(k in d, k);
  assert.equal(d.gravity, 10.725);
});

test('defaultParams returns a fresh object each time', () => {
  const a = defaultParams();
  const b = defaultParams();
  assert.notEqual(a, b);
  assert.deepEqual(a, b);
  a.gravity = 1;
  assert.equal(defaultParams().gravity, 10.725);
  assert.equal(Object.keys(a).length, PARAM_DEFS.length);
});

test('resolveParams clamps, ignores unknown keys and bad values', () => {
  const p = resolveParams({ gravity: 999, topSpeedScale: 0.1, reactionTimeScale: 1.5, bogus: 3, airDrag: 'abc', catchDifficulty: NaN, accelScale: '1.2', tackleDifficulty: null });
  assert.equal(p.gravity, 16);
  assert.equal(p.topSpeedScale, 0.7);
  assert.equal(p.reactionTimeScale, 1.5);
  assert.equal('bogus' in p, false);
  assert.equal(p.airDrag, paramDef('airDrag').default);
  assert.equal(p.catchDifficulty, 1);
  assert.equal(p.accelScale, 1.2, 'numeric strings from form inputs are accepted');
  assert.equal(p.tackleDifficulty, 1);
  assert.deepEqual(resolveParams(), defaultParams());
  assert.deepEqual(resolveParams(null), defaultParams());
  assert.deepEqual(resolveParams({}), defaultParams());
  assert.deepEqual(Object.keys(p), Object.keys(defaultParams()), 'stable key order');
  assert.equal(clampParam('gravity', 2), 5);
  assert.equal(clampParam('nope', 2), undefined);
  // idempotent
  assert.deepEqual(resolveParams(p), p);
});

test('diffParams keeps only non-default entries', () => {
  assert.deepEqual(diffParams(defaultParams()), {});
  assert.deepEqual(diffParams({ gravity: 12, topSpeedScale: 1, junk: 1 }), { gravity: 12 });
  assert.deepEqual(diffParams(undefined), {});
});
