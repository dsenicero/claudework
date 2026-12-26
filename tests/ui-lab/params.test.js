// Coaching Lab sliders: the catalogue covers every engine parameter, the slider edit reaches play.params and
// world.P, and EVERY parameter is consumed by the simulation (moving it across its range changes recordings).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PARAM_DEFS, defaultParams } from '../../src/core/params.js';
import { createWorld } from '../../src/sim/engine.js';
import { clonePlay, validatePlay } from '../../src/offense/playbuilder.js';
import { createStore } from '../../src/ui/store.js';
import {
  LAB_GROUPS, LAB_PARAM_META, labParamList, labParamGroups, paramValue, changedParamKeys, setParam, resetParams,
  paramFraction, paramActivity, formatParamValue, resolvedParams,
} from '../../src/analysis/labParams.js';
import { paramSensitivity, probePlayFor } from '../../src/analysis/labChecks.js';
import { basePlay, withCoverage } from './helpers.js';

test('catalogue: every engine parameter has a group, a unit and a plain-English explanation', () => {
  const list = labParamList();
  assert.equal(list.length, PARAM_DEFS.length);
  const groupIds = LAB_GROUPS.map((g) => g.id);
  for (const p of list) {
    assert.ok(LAB_PARAM_META[p.key], `${p.key}: no coaching metadata (it would land in "Other")`);
    assert.ok(groupIds.includes(p.group) && p.group !== 'other', `${p.key}: group ${p.group}`);
    assert.ok(p.plain.length >= 40, `${p.key}: explanation too short`);
    assert.ok(!/\[derive\]/.test(p.plain + p.doc), `${p.key}: engine marker leaked into the text`);
    assert.ok(typeof p.unit === 'string' && p.unit.length > 0, `${p.key}: unit`);
    assert.ok(p.min < p.max && p.default >= p.min && p.default <= p.max && p.step > 0, `${p.key}: range`);
  }
  for (const key of Object.keys(LAB_PARAM_META)) assert.ok(PARAM_DEFS.some((d) => d.key === key), `${key}: metadata for a parameter the engine does not have`);
});

test('groups: each parameter appears exactly once, in the eight coaching groups', () => {
  const groups = labParamGroups();
  const seen = [];
  for (const g of groups) for (const p of g.params) seen.push(p.key);
  assert.deepEqual(seen.slice().sort(), PARAM_DEFS.map((d) => d.key).sort());
  assert.equal(new Set(seen).size, seen.length);
  assert.deepEqual(groups.map((g) => g.id), ['physics', 'perception', 'qb', 'coverage', 'line', 'catch', 'tackle', 'environment']);
  const env = groups.find((g) => g.id === 'environment').params.map((p) => p.key);
  assert.ok(env.includes('windEffect') && env.includes('gravity') && env.includes('airDrag'));
});

test('setParam: clamps, snaps to the slider step and stores only what differs from the defaults', () => {
  const play = clonePlay(basePlay());
  assert.equal(setParam(play, 'topSpeedScale', 1.1), 1.1);
  assert.deepEqual(play.params, { topSpeedScale: 1.1 });
  assert.equal(setParam(play, 'topSpeedScale', 9), 1.3, 'clamped to the maximum');
  assert.equal(setParam(play, 'topSpeedScale', 1.1234), 1.12, 'snapped to the 0.01 step');
  assert.equal(setParam(play, 'gravity', 10.725), 10.725);
  assert.deepEqual(play.params, { topSpeedScale: 1.12 }, 'a default value is not stored');
  assert.equal(setParam(play, 'nope', 3), undefined);
  assert.deepEqual(changedParamKeys(play), ['topSpeedScale']);
  assert.equal(paramValue(play, 'topSpeedScale'), 1.12);
  assert.equal(paramValue(play, 'accelScale'), 1);
  setParam(play, 'airDrag', 0.01);
  assert.equal(resetParams(play, ['topSpeedScale']), 1);
  assert.deepEqual(play.params, { airDrag: 0.01 });
  assert.equal(resetParams(play), 1);
  assert.deepEqual(play.params, {});
  assert.deepEqual(validatePlay(play), []);
});

test('display helpers: value text, default-marker position, wind-effect activity', () => {
  assert.equal(formatParamValue('topSpeedScale', 1), '1.00');
  assert.equal(formatParamValue('gravity', 10.725), '10.725');
  assert.equal(formatParamValue('qbVisionHalfAngleDeg', 32), '32');
  assert.equal(paramFraction('topSpeedScale', 1), 0.5);
  assert.equal(paramFraction('routeBreakPenalty', 0), 0);
  assert.equal(paramFraction('routeBreakPenalty', 99), 1);
  const calm = basePlay();
  assert.equal(paramActivity(calm, 'windEffect').active, false);
  assert.match(paramActivity(calm, 'windEffect').reason, /wind is calm/);
  assert.equal(paramActivity(probePlayFor(calm, 'windEffect'), 'windEffect').active, true);
  assert.equal(paramActivity(calm, 'gravity').active, true);
  assert.deepEqual(resolvedParams(calm), defaultParams());
});

test('the slider edit goes through the store into play.params, with one undo step per gesture', () => {
  const store = createStore();
  const { actions } = store;
  for (const v of [1.05, 1.1, 1.2]) {
    store.dispatch(actions.updatePlay((d) => { setParam(d, 'topSpeedScale', v); }, { coalesce: 'lab:param:topSpeedScale', applyDefense: false }));
  }
  store.dispatch(actions.endGesture());
  assert.deepEqual(store.getState().play.params, { topSpeedScale: 1.2 });
  assert.equal(store.getState().history.undo.length, 1);
  store.dispatch(actions.undo());
  assert.deepEqual(store.getState().play.params, {});
});

test('every parameter reaches world.P at both ends of its slider', () => {
  for (const d of PARAM_DEFS) {
    for (const v of [d.min, d.max]) {
      const play = clonePlay(basePlay());
      setParam(play, d.key, v);
      const world = createWorld(play, { seed: 1, record: false });
      assert.equal(world.P[d.key], v, `${d.key} = ${v} did not reach world.P`);
    }
  }
});

// The play each parameter is proven on. Most act on any pass play; a few need a situation that exercises them.
const SCENARIOS = {
  windEffect: { why: 'needs wind', play: () => probePlayFor(basePlay(), 'windEffect') },
  sackRange: { why: 'needs free rushers reaching the quarterback', play: () => withCoverage('cover0_blitz') },
  mentalErrorScale: { why: 'needs man defenders reading route stems', play: () => withCoverage('cover1') },
  defCommErrorRate: {
    why: 'needs zone pass-offs between error-prone defenders',
    play: () => withCoverage('cover3', (p) => {
      for (const d of p.defense.players) Object.assign(d.attrs, { awr: 25, dis: 25, prc: 25 });
    }),
  },
};

test('ALL parameters are consumed: moving each across its range changes the recorded simulation', { timeout: 240000 }, () => {
  const dead = [];
  const report = [];
  const caches = new Map();
  for (const d of PARAM_DEFS) {
    const sc = SCENARIOS[d.key];
    const label = sc ? d.key : 'default';
    if (!caches.has(label)) caches.set(label, { play: sc ? sc.play() : basePlay(), refCache: {} });
    const { play, refCache } = caches.get(label);
    let changed = 0;
    let runs = 0;
    // two seeds first; more only for a parameter that has not shown an effect yet. "Changed" = the per-tick frame
    // data or the play's Result differs from the same seed at the current value.
    for (const seeds of [[101, 202], [303, 404, 505, 606], [707, 808, 909, 1010, 1111, 1212]]) {
      const r = paramSensitivity(play, d.key, { seeds, refCache });
      changed += r.affected;
      runs += r.runs;
      if (changed > 0) break;
    }
    report.push(`${d.key}: ${changed}/${runs}`);
    if (changed === 0) dead.push(`${d.key} (${runs} runs${sc ? `, scenario: ${sc.why}` : ''})`);
  }
  assert.deepEqual(dead, [], `parameters with no effect on any recording:\n${dead.join('\n')}\nall: ${report.join(', ')}`);
});

test('the wind-effect slider really is inert without wind (which is what the panel says)', () => {
  const r = paramSensitivity(basePlay(), 'windEffect', { seeds: [101, 202] });
  assert.equal(r.affected, 0);
  assert.equal(r.live, false);
});
