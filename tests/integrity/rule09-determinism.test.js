// SIMULATION INTEGRITY RULE 9 (SPEC section 16):
//   "Identical configurations and random seeds must reproduce identical outcomes (byte-identical telemetry)."
//
// Proof: 20 deliberately varied plays (formations, personnel groupings, concepts, coverages, fronts, pressures, field
// position, pre-snap motion, custom assignments, edited attributes, Coaching-Lab parameter overrides) are each run
// twice from scratch with the same seed. The complete telemetry - JSON.stringify of the recording (every frame of
// every player, the ball, the quarterback's read state, per-tick metrics), of the event log and of the result - must
// be the same STRING. Because a string comparison of ~1 MB per play catches a single differing digit, any use of
// Math.random, wall-clock time, iteration-order dependence or state leaking between plays fails here.
// Also covered: runs interleaved tick by tick, a deep copy of the config, the three recording modes agreeing on the
// outcome, and the converse - a different seed really produces a different play (so the seed is not ignored).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlay, defaultPlay, clonePlay, createWorld, step, runPlay, runPlayLight, withOverrides, withAttr, withParams,
  withVariance, withRoute, parkedZone, fnv1a,
} from './helpers.js';
import { applyMotion } from '../../src/offense/motion.js';

function spec(formationId, personnel, conceptId, defPersonnel, coverageId, extra = {}) {
  return buildPlay({ formationId, personnel, conceptId, defense: { personnel: defPersonnel, coverageId, ...(extra.defense || {}) }, situation: extra.situation, seed: extra.seed });
}

/** 20 varied plays: [label, PlayConfig]. */
function variedPlays() {
  const list = [
    ['demo: trips dagger vs nickel cover 3', defaultPlay()],
    ['trips dagger vs tampa 2', defaultPlay({ defense: { coverageId: 'tampa2' } })],
    ['trips dagger vs quarters match', defaultPlay({ defense: { coverageId: 'quarters_match' } })],
    ['2x2 four verticals vs cover 2', spec('gun_2x2', '11', 'four_verticals', 'nickel', 'cover2')],
    ['bunch mesh vs cover 1', spec('gun_bunch_r', '11', 'mesh', 'nickel', 'cover1')],
    ['empty stick vs cover 0 blitz', spec('gun_empty', '10', 'stick', 'dime', 'cover0_blitz')],
    ['spread smash vs cover 2 man', spec('gun_spread', '10', 'smash', 'dime', 'cover2_man')],
    ['singleback flood vs 4-3 cover 3 sky', spec('singleback', '12', 'flood', '43', 'cover3_sky')],
    ['i-form sail vs 3-4 cover 1 robber', spec('i_form', '21', 'sail', '34', 'cover1_robber')],
    ['pistol levels vs big nickel cover 6', spec('pistol', '11', 'levels', 'big_nickel', 'cover6')],
    ['y-off y-cross vs zone blitz', spec('gun_y_off', '11', 'y_cross', 'nickel', 'zone_blitz')],
    ['five wide hoss y-juke vs quarter cover 4 drop', spec('five_wide', '00', 'hoss_y_juke', 'quarter', 'cover4_drop')],
    ['strong i drive vs 4-3 cover 3 buzz, left hash, red zone', spec('strong_i', '21', 'drive', '43', 'cover3_buzz', { situation: { losX: 96, ballY: 'L', down: 3, distance: 6 } })],
    ['trips left mills vs dollar cover 0, right hash, backed up', spec('gun_trips_l', '11', 'mills', 'dollar', 'cover0', { situation: { losX: 12, ballY: 'R' } })],
    ['tight scissors vs cover 3 with press and a disguise', spec('gun_tight', '12', 'scissors', 'nickel', 'cover3', { defense: { pressLevel: 2, disguiseId: 'cover2_shell', cushion: 4 } })],
    ['unbalanced shallow cross vs bear front cover 1', spec('unbalanced_r', '11', 'shallow_cross', 'nickel', 'cover1', { defense: { frontId: 'bear' } })],
  ];
  // custom per-defender assignments
  list.push(['demo with custom zones and a blitz', withOverrides(defaultPlay(), {
    MIKE: parkedZone(6, -3, 4),
    WILL: { type: 'blitz', lane: 'B_L', delay: 0.2 },
    SS: { type: 'spy', targetId: 'QB', depth: 6 },
  })]);
  // edited attributes, variance and Coaching-Lab parameters
  let tuned = withAttr(defaultPlay({ defense: { coverageId: 'cover1' } }), 'Z', { spd: 99, mrr: 99 });
  tuned = withAttr(tuned, 'QB', { thp: 99, pro: 30 });
  tuned = withVariance(withParams(tuned, { topSpeedScale: 1.05, reactionTimeScale: 1.4, airDrag: 0.004, qbRiskScale: 1.5 }), { performance: 1, reaction: 1, alignment: 0.6, qbAccuracy: 1 });
  list.push(['demo vs cover 1 with edited ratings, params and maximum variance', tuned]);
  // pre-snap motion (snapTick > 0)
  const motion = clonePlay(defaultPlay());
  motion.offense.players = applyMotion(motion.offense.players, 'H', 'jet');
  list.push(['demo with jet motion', motion]);
  // an edited route
  list.push(['demo with a hand-edited route (Z post) vs hank-style cover 2', withRoute(defaultPlay({ defense: { coverageId: 'cover2' } }), 'Z', 'post', { depth: 14 })]);
  return list;
}

const PLAYS = variedPlays();
const SEED_OF = (i) => 9000 + i * 131;

function telemetry(play, seed) {
  const r = runPlay(play, { seed, record: true });
  return { rec: JSON.stringify(r.recording), events: JSON.stringify(r.events), result: JSON.stringify(r.result), frames: r.recording.frames.length };
}

test('rule 9: the suite really covers 20 different plays', () => {
  assert.equal(PLAYS.length, 20);
  const fingerprints = new Set(PLAYS.map(([, p]) => fnv1a(JSON.stringify({ o: p.offense, d: p.defense, s: p.situation, v: p.variance, p: p.params }))));
  assert.equal(fingerprints.size, 20, 'the 20 plays must be 20 different configurations');
  const formations = new Set(PLAYS.map(([, p]) => p.offense.formationId));
  const coverages = new Set(PLAYS.map(([, p]) => p.defense.coverageId));
  const concepts = new Set(PLAYS.map(([, p]) => p.offense.conceptId));
  assert.ok(formations.size >= 12, `only ${formations.size} formations`);
  assert.ok(coverages.size >= 12, `only ${coverages.size} coverages`);
  assert.ok(concepts.size >= 12, `only ${concepts.size} concepts`);
  // the motion play really snaps the ball late (pre-snap ticks are part of the telemetry too)
  const motionPlay = PLAYS.find(([label]) => label.includes('motion'))[1];
  assert.ok(createWorld(motionPlay, { seed: 1, record: false }).snapTick > 0, 'the motion play must have a pre-snap phase');
});

test('rule 9: same config + same seed -> byte-identical recording, events and result (20 varied plays)', (t) => {
  let bytes = 0;
  const outcomes = {};
  for (let i = 0; i < PLAYS.length; i++) {
    const [label, play] = PLAYS[i];
    const seed = SEED_OF(i);
    const a = telemetry(play, seed);
    const b = telemetry(play, seed);
    assert.ok(a.frames > 30, `${label}: the play barely ran (${a.frames} frames)`);
    assert.ok(a.rec === b.rec, `${label}: recordings differ between two runs with seed ${seed} (hash ${fnv1a(a.rec)} vs ${fnv1a(b.rec)})`);
    assert.ok(a.events === b.events, `${label}: event logs differ between two runs with seed ${seed}`);
    assert.ok(a.result === b.result, `${label}: results differ between two runs with seed ${seed}`);
    bytes += a.rec.length;
    const o = JSON.parse(a.result).outcome;
    outcomes[o] = (outcomes[o] || 0) + 1;
  }
  t.diagnostic(`${(bytes / 1e6).toFixed(1)} MB of telemetry compared byte for byte; outcomes ${JSON.stringify(outcomes)}`);
});

test('rule 9: independent of run order, of other plays run in between, and of the config object identity', () => {
  // Reference telemetry, in order.
  const ref = PLAYS.map(([, play], i) => telemetry(play, SEED_OF(i)).rec);
  // Reverse order, on deep copies of the configs, with unrelated plays run in between.
  for (let i = PLAYS.length - 1; i >= 0; i--) {
    runPlayLight(PLAYS[(i + 7) % PLAYS.length][1], 424242 + i);
    const copy = clonePlay(PLAYS[i][1]);
    const again = telemetry(copy, SEED_OF(i)).rec;
    assert.ok(again === ref[i], `${PLAYS[i][0]}: telemetry changed when run in a different order on a copy of the config`);
  }
});

test('rule 9: two worlds stepped alternately do not disturb each other', () => {
  for (const i of [0, 4, 10, 16]) {
    const [label, play] = PLAYS[i];
    const other = PLAYS[(i + 3) % PLAYS.length][1];
    const ref = telemetry(play, SEED_OF(i));
    const w1 = createWorld(play, { seed: SEED_OF(i), record: true });
    const w2 = createWorld(other, { seed: 77 + i, record: true });
    let guard = 0;
    while ((w1.phase !== 'dead' || w2.phase !== 'dead') && guard++ < 4000) {
      step(w1);
      step(w2);
      step(w2);
    }
    assert.equal(w1.phase, 'dead');
    assert.ok(JSON.stringify(w1.events) === ref.events, `${label}: events changed when another world was stepped in between`);
    assert.ok(JSON.stringify(w1.result) === ref.result, `${label}: result changed when another world was stepped in between`);
  }
});

test('rule 9: the outcome does not depend on whether (or how) the play is being recorded', () => {
  for (let i = 0; i < PLAYS.length; i += 3) {
    const [label, play] = PLAYS[i];
    const seed = SEED_OF(i);
    const full = runPlay(play, { seed, record: true });
    const light = runPlay(play, { seed, record: 'light' });
    const none = runPlayLight(play, seed);
    assert.ok(JSON.stringify(full.result) === JSON.stringify(light.result), `${label}: result differs between full and light recording`);
    assert.ok(JSON.stringify(full.result) === JSON.stringify(none.result), `${label}: result differs with the recorder off`);
    assert.ok(JSON.stringify(full.events) === JSON.stringify(none.events), `${label}: events differ with the recorder off`);
  }
});

test('rule 9 (converse): a different seed gives a different play - the seed is what drives the variance', () => {
  let differentResults = 0;
  for (let i = 0; i < PLAYS.length; i++) {
    const [label, play] = PLAYS[i];
    const a = telemetry(play, SEED_OF(i));
    const b = telemetry(play, SEED_OF(i) + 1);
    assert.ok(a.rec !== b.rec, `${label}: seeds ${SEED_OF(i)} and ${SEED_OF(i) + 1} produced the identical recording`);
    if (a.result !== b.result) differentResults++;
  }
  // Not every pair of seeds changes the result line, but most do.
  assert.ok(differentResults >= PLAYS.length * 0.5, `only ${differentResults}/20 plays changed their result with a different seed`);
  // play.seed is the default seed; an explicit opts.seed overrides it.
  const p = clonePlay(PLAYS[0][1]);
  p.seed = 31337;
  assert.ok(JSON.stringify(runPlay(p).recording) === JSON.stringify(runPlay(PLAYS[0][1], { seed: 31337 }).recording), 'play.seed and opts.seed must mean the same thing');
});
