// Determinism torture test (ARCHITECTURE section 0.1, SPEC integrity rules 9 and 10): the same PlayConfig and seed
// must give a byte-identical recording, whatever ran before it in the same process (module-level scratch objects),
// however the play document was obtained (built, JSON round trip, normalised, deep-frozen), and the recording must
// survive serialisation unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FORMATION_IDS, supportedPersonnel } from '../../src/offense/formations.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { buildPlay, defaultPlay, normalizePlay } from '../../src/offense/playbuilder.js';
import { COVERAGE_IDS } from '../../src/defense/coverages.js';
import { PACKAGES } from '../../src/defense/personnel.js';
import { FRONTS } from '../../src/defense/fronts.js';
import { createWorld, step, runPlay, runPlayLight } from '../../src/sim/engine.js';
import { finalize, serialize, deserialize } from '../../src/sim/recording.js';

const PLAY_COUNT = 25;

function specAt(i) {
  const formationId = FORMATION_IDS[(i * 7) % FORMATION_IDS.length];
  const fits = supportedPersonnel(formationId);
  return {
    formationId,
    personnel: fits[(i * 3) % fits.length],
    conceptId: CONCEPT_IDS[(i * 5) % CONCEPT_IDS.length],
    defense: {
      coverageId: COVERAGE_IDS[(i * 4) % COVERAGE_IDS.length],
      personnel: PACKAGES[(i * 2) % PACKAGES.length].id,
      frontId: FRONTS[(i * 3) % FRONTS.length].id,
      pressLevel: i % 4 === 3 ? 1 : 0,
    },
    situation: { ballY: ['M', 'L', 'R'][i % 3], losX: 22 + ((i * 11) % 66), down: 1 + (i % 4), distance: 3 + (i % 9), weather: { windX: (i % 5) - 2, windY: (i % 3) - 1, rain: (i % 4) / 4 } },
    variance: { performance: (i % 5) / 4, reaction: ((i + 1) % 5) / 4, alignment: i % 2 ? 0.5 : 0, qbAccuracy: ((i + 2) % 5) / 4, recognition: 0.5, rush: ((i + 3) % 5) / 4, execution: 0.5 },
    motion: i % 6 === 5 ? { playerId: 'H', type: 'jet' } : undefined,
    seed: 7000 + i * 977,
  };
}

function buildAt(i) {
  if (i === 0) return defaultPlay();
  const spec = specAt(i);
  try {
    return buildPlay(spec);
  } catch (e) {
    // a motion the formation cannot run (no such player) is not what this test is about
    return buildPlay({ ...spec, motion: undefined });
  }
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

function record(play, seed) {
  return JSON.stringify(runPlay(play, { seed, record: true }).recording);
}

const PLAYS = [];
for (let i = 0; i < PLAY_COUNT; i++) PLAYS.push(buildAt(i));

test('the 25 torture plays are 25 different matchups', () => {
  const seen = {};
  for (const p of PLAYS) seen[`${p.offense.formationId}|${p.offense.personnel}|${p.offense.conceptId}|${p.defense.coverageId}|${p.defense.personnel}`] = true;
  assert.equal(Object.keys(seen).length, PLAY_COUNT);
});

test('25 plays x 2 runs: byte-identical recordings', () => {
  const first = PLAYS.map((p) => record(p, p.seed));
  // second pass in REVERSE order, so every play runs after a different predecessor than the first time
  for (let i = PLAY_COUNT - 1; i >= 0; i--) {
    const again = record(PLAYS[i], PLAYS[i].seed);
    assert.equal(again.length, first[i].length, `play ${i} (${PLAYS[i].name}): recording length differs between runs`);
    assert.ok(again === first[i], `play ${i} (${PLAYS[i].name}): recordings differ between runs`);
  }
  for (let i = 0; i < PLAY_COUNT; i++) {
    const rec = JSON.parse(first[i]);
    assert.ok(rec.frames.length > 30, `play ${i} recorded only ${rec.frames.length} frames`);
    assert.ok(rec.result && typeof rec.result.outcome === 'string', `play ${i} has no result`);
    assert.equal(first[i].indexOf('NaN'), -1);
  }
});

test('running a play never mutates the PlayConfig, and a deep-frozen play gives the same recording', () => {
  for (let i = 0; i < PLAY_COUNT; i++) {
    const play = PLAYS[i];
    const before = JSON.stringify(play);
    const a = record(play, play.seed);
    assert.equal(JSON.stringify(play), before, `play ${i} was mutated by the simulation`);
    const frozen = deepFreeze(JSON.parse(before));
    assert.ok(record(frozen, frozen.seed) === a, `play ${i}: frozen JSON copy records differently`);
  }
});

test('a play that went through JSON and normalizePlay simulates identically', () => {
  for (let i = 0; i < PLAY_COUNT; i++) {
    const play = PLAYS[i];
    const loaded = normalizePlay(JSON.parse(JSON.stringify(play)));
    assert.ok(record(loaded, play.seed) === record(play, play.seed), `play ${i} (${play.name}): normalised copy records differently`);
  }
});

test('recording JSON round trip: serialize -> deserialize -> serialize is the identity', () => {
  for (let i = 0; i < PLAY_COUNT; i++) {
    const rec = runPlay(PLAYS[i], { seed: PLAYS[i].seed, record: true }).recording;
    const json = serialize(rec);
    assert.equal(typeof json, 'string');
    const back = deserialize(json);
    assert.deepEqual(back, JSON.parse(JSON.stringify(rec)), `play ${i}: deserialised recording differs`);
    assert.ok(serialize(back) === json, `play ${i}: second serialisation differs`);
    assert.ok(JSON.stringify(rec) === JSON.stringify(JSON.parse(JSON.stringify(rec))), `play ${i}: recording is not plain JSON`);
  }
});

test('stepping by hand, runPlay and runPlayLight agree on result and events', () => {
  for (let i = 0; i < PLAY_COUNT; i += 3) {
    const play = PLAYS[i];
    const full = runPlay(play, { seed: play.seed, record: true });
    const world = createWorld(play, { seed: play.seed, record: true });
    let guard = 0;
    while (world.phase !== 'dead' && guard++ < 2000) step(world);
    assert.ok(JSON.stringify(finalize(world)) === JSON.stringify(full.recording), `play ${i}: manual stepping differs from runPlay`);
    const light = runPlayLight(play, play.seed);
    assert.equal(JSON.stringify(light.result), JSON.stringify(full.result), `play ${i}: light result differs`);
    assert.equal(JSON.stringify(light.events), JSON.stringify(full.events), `play ${i}: light events differ`);
    // stepping a dead world is a no-op
    const tick = world.tick;
    step(world);
    assert.equal(world.tick, tick);
  }
});

test('the seed matters: different seeds change the recording, the same seed option overrides play.seed consistently', () => {
  let differ = 0;
  for (let i = 0; i < PLAY_COUNT; i += 2) {
    const play = PLAYS[i];
    const a = record(play, 1);
    const b = record(play, 2);
    if (a !== b) differ++;
    assert.ok(record({ ...play, seed: 2 }, undefined) === b, `play ${i}: opts.seed and play.seed disagree`);
  }
  assert.ok(differ >= 10, `only ${differ} of 13 plays changed with the seed`);
});
