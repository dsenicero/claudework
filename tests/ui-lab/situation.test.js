// Situation editor: conversions, presets, and - field by field - proof of what the engine reacts to and what it
// only stores (the editor offers controls for the first kind and plain text for the second).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import { validatePlay } from '../../src/offense/playbuilder.js';
import { createStore } from '../../src/ui/store.js';
import {
  SITUATION_FIELDS, SITUATION_PRESETS, situationField, situationPreset, presetActive, yardsFromOwnGoal, losXFromYards,
  yardLineText, yardsToGoalFrom, maxDistanceAt, hashOf, hashY, mphToYds, ydsToMph, clockText, scoreText, windText,
  downText, lateGameEffects, windPatch, rainPatch, situationValue, situationPatch, WIND_MAX_MPH,
} from '../../src/analysis/labSituation.js';
import { basePlay, withSituation, seedsThatDiffer } from './helpers.js';

test('conversions: yard line, hash, wind, clock and score text', () => {
  assert.equal(yardsFromOwnGoal(45), 35);
  assert.equal(losXFromYards(35), 45);
  assert.equal(losXFromYards(0), 11, 'clamped to the 1');
  assert.equal(losXFromYards(140), 109, 'clamped to the opponent 1');
  assert.equal(yardLineText(35), 'OWN 35');
  assert.equal(yardLineText(50), '50');
  assert.equal(yardLineText(97), 'OPP 3');
  assert.equal(yardsToGoalFrom(107), 3);
  assert.equal(maxDistanceAt(107), 3);
  assert.equal(hashOf(FIELD.HASH_L), 'L');
  assert.equal(hashOf(FIELD.HASH_R), 'R');
  assert.equal(hashOf(FIELD.CENTER_Y), 'M');
  assert.equal(hashOf(25), 'custom');
  assert.equal(hashY('L'), FIELD.HASH_L);
  assert.ok(Math.abs(ydsToMph(mphToYds(17)) - 17) < 1e-9);
  assert.ok(mphToYds(WIND_MAX_MPH) <= 15, 'the largest wind offered is inside the engine limit');
  assert.equal(clockText(125), '2:05');
  assert.equal(clockText(900), '15:00');
  assert.equal(scoreText(0), 'Tied');
  assert.equal(scoreText(-4), 'Offense trails by 4');
  assert.equal(scoreText(3), 'Offense leads by 3');
  assert.equal(windText({ windX: 0, windY: 0 }), 'Calm');
  assert.equal(windText({ windX: mphToYds(12), windY: mphToYds(-5) }), '12 mph tailwind, 5 mph toward the offense\'s right');
  assert.equal(downText({ down: 3, distance: 9, losX: 45 }), '3rd & 9');
  assert.equal(downText({ down: 1, distance: 3, losX: 107 }), '1st & goal');
});

test('weather patches keep the other weather values (setSituation merges shallowly)', () => {
  const s = { weather: { windX: 1, windY: 2, rain: 0.5 } };
  assert.deepEqual(windPatch(s, 10, null), { weather: { windX: mphToYds(10), windY: 2, rain: 0.5 } });
  assert.deepEqual(windPatch(s, null, 99).weather.windY, mphToYds(WIND_MAX_MPH));
  assert.deepEqual(rainPatch(s, 2), { weather: { windX: 1, windY: 2, rain: 1 } });
  assert.deepEqual(situationPatch(s, 'rain', 0.2), { weather: { windX: 1, windY: 2, rain: 0.2 } });
  assert.deepEqual(situationPatch(s, 'down', 3), { down: 3 });
  assert.equal(situationValue(s, 'windY'), 2);
});

test('late-game rules are described exactly when the engine applies them', () => {
  assert.deepEqual(lateGameEffects({ down: 1, quarter: 1, clockSec: 900, scoreDiff: 0 }), []);
  assert.match(lateGameEffects({ down: 1, quarter: 4, clockSec: 120, scoreDiff: -4 }).join(' '), /pressing.*sideline/);
  assert.match(lateGameEffects({ down: 1, quarter: 4, clockSec: 200, scoreDiff: 7 }).join(' '), /protecting the lead.*stay in bounds/);
  assert.match(lateGameEffects({ down: 1, quarter: 2, clockSec: 60, scoreDiff: 10 }).join(' '), /sideline/);
  assert.match(lateGameEffects({ down: 4, quarter: 1, clockSec: 900, scoreDiff: 0 }).join(' '), /4th down/);
  assert.match(lateGameEffects({ down: 3, quarter: 1, clockSec: 900, scoreDiff: 0 }).join(' '), /sticks/);
});

test('presets: applied through the store they give a valid play and read back as active', () => {
  assert.deepEqual(SITUATION_PRESETS.map((p) => p.id), ['backed_up', 'midfield', 'red_zone', 'goal_line', 'third_long', 'two_minute']);
  for (const preset of SITUATION_PRESETS) {
    const store = createStore();
    assert.equal(presetActive(store.getState().play.situation, preset), false, `${preset.id} is not active on the demo play`);
    store.dispatch(store.actions.setSituation({ ...preset.patch }));
    const play = store.getState().play;
    assert.deepEqual(validatePlay(play), [], `${preset.id}: valid play`);
    assert.equal(presetActive(play.situation, preset), true, `${preset.id}: active after applying`);
    for (const key of Object.keys(preset.patch)) assert.ok(situationField(key) && situationField(key).simulated, `${preset.id} sets ${key}, which must be a simulated field`);
  }
  const goal = createStore();
  goal.dispatch(goal.actions.setSituation({ ...situationPreset('goal_line').patch }));
  assert.equal(downText(goal.getState().play.situation), '1st & goal');
  assert.equal(goal.getState().play.situation.losX, 107);
  // 3rd & long from the 3: the engine clamps the distance to the goal line and the preset still reads as active
  goal.dispatch(goal.actions.setSituation({ ...situationPreset('third_long').patch }));
  assert.equal(goal.getState().play.situation.distance, 3);
  assert.equal(presetActive(goal.getState().play.situation, situationPreset('third_long')), true);
});

test('the hash control moves the ball and both alignments follow', () => {
  const store = createStore();
  const before = store.getState().play;
  store.dispatch(store.actions.setSituation({ ballY: hashY('L') }));
  const after = store.getState().play;
  assert.equal(hashOf(after.situation.ballY), 'L');
  assert.notDeepEqual(after.offense.players.map((p) => p.align), before.offense.players.map((p) => p.align));
  assert.deepEqual(validatePlay(after), []);
});

// Two situations per field that differ ONLY in that field. Late-game fields are tested inside a late-game context,
// because that is the only time the engine reads them.
const LATE = { quarter: 4, clockSec: 60, scoreDiff: -7 };
const PROBES = {
  down: [{ down: 1 }, { down: 4 }],
  distance: [{ down: 3, distance: 10 }, { down: 3, distance: 2 }],
  losX: [{ losX: 45 }, { losX: 100 }],
  ballY: [{ ballY: 'M' }, { ballY: 'L' }],
  quarter: [{ ...LATE, quarter: 1 }, LATE],
  clockSec: [{ ...LATE, clockSec: 900 }, LATE],
  scoreDiff: [{ ...LATE, scoreDiff: 7 }, LATE],
  offAggression: [{ offAggression: 0 }, { offAggression: 1 }],
  fatigue: [{ fatigue: 0 }, { fatigue: 0.8 }],
  windX: [{ weather: { windX: 0, windY: 0, rain: 0 } }, { weather: { windX: 12, windY: 0, rain: 0 } }],
  windY: [{ weather: { windX: 0, windY: 0, rain: 0 } }, { weather: { windX: 0, windY: 12, rain: 0 } }],
  rain: [{ weather: { windX: 0, windY: 0, rain: 0 } }, { weather: { windX: 0, windY: 0, rain: 1 } }],
  defAggression: [{ defAggression: 0 }, { defAggression: 1 }],
  timeoutsOff: [{ timeoutsOff: 3 }, { timeoutsOff: 0 }],
  timeoutsDef: [{ timeoutsDef: 3 }, { timeoutsDef: 0 }],
};
const SEEDS = [11, 22, 33, 44, 55, 66, 77, 88];

test('every field the editor offers a control for changes the simulation', { timeout: 240000 }, () => {
  const dead = [];
  for (const f of SITUATION_FIELDS.filter((x) => x.simulated)) {
    assert.ok(PROBES[f.key], `${f.key}: no probe`);
    const [a, b] = PROBES[f.key].map(withSituation);
    if (seedsThatDiffer(a, b, SEEDS, true) === 0) dead.push(f.key);
  }
  assert.deepEqual(dead, [], `situation fields labelled as simulated that changed no recording: ${dead.join(', ')}`);
});

test('the fields labelled "stored, not simulated" really change nothing', { timeout: 120000 }, () => {
  const stored = SITUATION_FIELDS.filter((x) => !x.simulated).map((f) => f.key);
  assert.deepEqual(stored, ['defAggression', 'timeoutsOff', 'timeoutsDef']);
  for (const key of stored) {
    const [a, b] = PROBES[key].map(withSituation);
    assert.equal(seedsThatDiffer(a, b, SEEDS.slice(0, 3), false), 0, `${key} changed a recording: it is simulated now, give it a control`);
  }
});

test('SITUATION_FIELDS covers every field of the engine\'s situation object', () => {
  const s = basePlay().situation;
  const keys = Object.keys(s).filter((k) => k !== 'weather').concat(Object.keys(s.weather));
  assert.deepEqual(keys.slice().sort(), SITUATION_FIELDS.map((f) => f.key).sort());
});
