// SIMULATION INTEGRITY RULE 8 (SPEC section 16):
//   "Defensive intelligence must depend on observable information and reaction time."
//
// The defence may only know what it can SEE (positions and velocities of the offence, the ball, the quarterback's
// eyes), and only after a human reaction delay. It may never know the play call. The tests are differential: run two
// plays that are IDENTICAL IN EVERYTHING THE DEFENCE CAN SEE up to some tick D and differ only in hidden intent
// (a route's later shape, the quarterback's progression order), with the same seed, and compare the recordings:
//
//   D        = first frame at which anything observable about the offence differs (any offensive player's
//              x / y / vx / vy / heading, the ball, the quarterback's look point);
//   defence  = first frame at which any defender's x / y / vx / vy / heading differs.
//
//   (a) No omniscience: the defence must be byte-identical in both plays through frame D + 5 - nobody reacts to a
//       route before the receiver's body shows it, and nobody reacts within 0.1 s of it showing (the fastest
//       reaction the attribute model allows is 0.18 s x the 0.7 variance floor = 0.126 s = 7.6 ticks).
//       And the defender covering that receiver DOES react, but only after his own reaction time (minus one tick
//       of rounding), computed from his ratings with the public derive().
//   (b) Reaction is an attribute, not a constant: the same corner with poor Reaction / Play Recognition / Route
//       Recognition / Awareness reacts to the same break measurably later than with elite ratings.
//   (c) Hidden intent of the quarterback: reordering his progression changes no defender's movement until the
//       quarterback's eyes, body or the ball have shown it (again plus the 0.1 s floor).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { derive } from '../../src/core/attributes.js';
import { resolveParams } from '../../src/core/params.js';
import {
  DT, defaultPlay, slowQb, routeLab, withRoute, withOverride, withVariance, withRating, withProgression, defPlayer,
  runPlay, recIdx, firstPhysicalDifference, firstOffenseObservableDifference, DEFENSE_IDXS, releaseTickOf, seedList,
  mean, fraction, fmt, ticksOf,
} from './helpers.js';

const REACTION_FLOOR_TICKS = 6; // 0.1 s: strictly below the fastest reaction the sim can produce (see header)
const MENTAL = ['rea', 'prc', 'rrc', 'awr'];

/** Z runs `template` against explicit off-man by CB2; route lab so the quarterback has no throw. */
function manLab(template, opts) {
  let p = slowQb(defaultPlay({ defense: { coverageId: 'cover1' } }));
  p = withRoute(p, 'Z', template, opts);
  p = routeLab(p, ['Z']);
  p = withOverride(p, 'CB2', { type: 'man', targetId: 'Z', technique: 'off', leverage: 'inside', cushion: 6 });
  return p;
}

function record(play, seed) {
  return runPlay(play, { seed, record: true }).recording;
}

/** { D, def, cb } first-difference frames between two recordings (-1 = never). */
function differences(recA, recB, cbId) {
  return {
    D: firstOffenseObservableDifference(recA, recB),
    def: firstPhysicalDifference(recA, recB, DEFENSE_IDXS),
    cb: cbId ? firstPhysicalDifference(recA, recB, [recIdx(recA, cbId)]) : -1,
    frames: Math.min(recA.frames.length, recB.frames.length),
  };
}

function assertNoEarlyReaction(d, label) {
  assert.ok(d.D !== 0, `${label}: the two plays must look identical at the snap`);
  if (d.D < 0) {
    // the offence never looked different: then the defence may never differ either
    assert.equal(d.def, -1, `${label}: the offence is observably identical for the whole play, yet a defender moved differently at frame ${d.def}`);
    return;
  }
  assert.ok(d.def === -1 || d.def >= d.D + REACTION_FLOOR_TICKS,
    `${label}: a defender's movement differs at frame ${d.def} (${fmt(d.def * DT)} s) but the offence only becomes observably different at frame ${d.D} (${fmt(d.D * DT)} s): the defence used information it could not have seen yet`);
}

test('rule 8a: go vs dig - no defender moves differently before the receiver\'s body shows the break (+ reaction floor)', (t) => {
  const goPlay = manLab('go');
  const digPlay = manLab('dig', { depth: 12 });
  const seeds = seedList(8, 8800);
  const lags = [];
  for (const seed of seeds) {
    const d = differences(record(goPlay, seed), record(digPlay, seed), 'CB2');
    // premise: the two routes share their stem - the receiver looks the same for the first 0.7 s at least
    assert.ok(d.D >= ticksOf(0.7), `seed ${seed}: the go and the dig already look different at frame ${d.D}; the stems should be identical`);
    assertNoEarlyReaction(d, `seed ${seed}`);
    if (d.cb >= 0) lags.push(d.cb - d.D);
  }
  assert.ok(lags.length >= seeds.length * 0.75, 'the man corner must eventually react to the dig (his path must differ from the go)');
  t.diagnostic(`routes become observably different at ~${fmt(mean(seeds.map((s) => differences(record(goPlay, s), record(digPlay, s)).D)) * DT)} s; the corner's path first differs ${fmt(mean(lags) * DT)} s later (min ${fmt(Math.min(...lags) * DT)} s)`);
});

test('rule 8a: the covering corner reacts no sooner than his own reaction time (exact, variance off)', (t) => {
  // With every variance amount at 0 the per-play multipliers are exactly 1, so the corner's reaction time is the
  // documented function of his ratings.
  const goPlay = withVariance(manLab('go'), 0);
  const digPlay = withVariance(manLab('dig', { depth: 12 }), 0);
  for (const rating of [45, 70, 95]) {
    const a = withRating(goPlay, 'CB2', MENTAL, rating);
    const b = withRating(digPlay, 'CB2', MENTAL, rating);
    const reaction = derive(defPlayer(a, 'CB2'), resolveParams(a.params)).reactionTime;
    const d = differences(record(a, 8801), record(b, 8801), 'CB2');
    assert.ok(d.D >= ticksOf(0.7));
    assertNoEarlyReaction(d, `rating ${rating}`);
    assert.ok(d.cb >= 0, `rating ${rating}: the corner never reacted to the dig`);
    const lag = d.cb - d.D;
    t.diagnostic(`mental ratings ${rating}: reaction time ${fmt(reaction, 3)} s (${fmt(reaction / DT, 1)} ticks); corner's path differs ${lag} ticks after the routes do`);
    assert.ok(lag >= Math.floor(reaction / DT) - 1, `rating ${rating}: the corner reacted ${lag} ticks (${fmt(lag * DT, 3)} s) after the break became visible; his reaction time is ${fmt(reaction, 3)} s`);
    // ... and he is not oblivious either: he has reacted within 1.2 s.
    assert.ok(lag <= ticksOf(1.2), `rating ${rating}: the corner needed ${fmt(lag * DT)} s to react to a break right in front of him`);
  }
});

test('rule 8b: poor Reaction / Recognition ratings make the same corner react later to the same break', (t) => {
  const seeds = seedList(14, 8850);
  const lagFor = (rating, seed) => {
    const a = withRating(manLab('go'), 'CB2', MENTAL, rating);
    const b = withRating(manLab('dig', { depth: 12 }), 'CB2', MENTAL, rating);
    const d = differences(record(a, seed), record(b, seed), 'CB2');
    assertNoEarlyReaction(d, `rating ${rating}, seed ${seed}`);
    return d.cb >= 0 ? d.cb - d.D : d.frames - d.D; // never reacted = slower than any reaction
  };
  const slow = seeds.map((s) => lagFor(40, s));
  const fast = seeds.map((s) => lagFor(95, s));
  const diff = slow.map((v, i) => v - fast[i]);
  t.diagnostic(`reaction lag to the break: ratings 40 -> ${fmt(mean(slow) * DT, 3)} s, ratings 95 -> ${fmt(mean(fast) * DT, 3)} s`);
  // Formula scale: reaction time alone is 0.36 s vs 0.19 s (10 ticks apart). Require at least 6 ticks (0.1 s) on
  // average and the right ordering in (almost) every seed.
  assert.ok(mean(diff) >= 6, `the 40-rated corner reacted only ${fmt(mean(diff) * DT, 3)} s later than the 95-rated one`);
  assert.ok(fraction(diff, (d) => d > 0) >= 0.85, `the poorly rated corner was slower in only ${fmt(100 * fraction(diff, (d) => d > 0), 0)} % of seeds`);
});

test('rule 8c: reordering the quarterback\'s progression moves no defender until his eyes / body / the ball show it', (t) => {
  // The stock demo play (everybody eligible, the quarterback really reads and throws).
  const base = defaultPlay();
  const orders = {
    'first read swapped (Z,H,X,RB vs X,H,Z,RB)': [['Z', 'H', 'X', 'RB'], ['X', 'H', 'Z', 'RB']],
    'later reads swapped (Z,H,X,RB vs Z,X,H,RB)': [['Z', 'H', 'X', 'RB'], ['Z', 'X', 'H', 'RB']],
    'last reads swapped (Z,H,X,RB vs Z,H,RB,X)': [['Z', 'H', 'X', 'RB'], ['Z', 'H', 'RB', 'X']],
  };
  for (const [name, [o1, o2]] of Object.entries(orders)) {
    const p1 = withProgression(base, o1);
    const p2 = withProgression(base, o2);
    const ds = [];
    for (const seed of seedList(6, 8900)) {
      const r1 = runPlay(p1, { seed, record: true });
      const r2 = runPlay(p2, { seed, record: true });
      const d = differences(r1.recording, r2.recording);
      assertNoEarlyReaction(d, `${name}, seed ${seed}`);
      ds.push(d);
      // If the two quarterbacks never looked or threw differently, the whole defence must be byte-identical.
      if (d.D < 0) assert.equal(d.def, -1);
      // Until the ball is released nothing but the eyes can differ; make sure the comparison covered real time.
      assert.ok(Math.min(r1.recording.frames.length, r2.recording.frames.length) > ticksOf(1.0) || releaseTickOf(r1.events) >= 0 || r1.result.sacked,
        `${name}, seed ${seed}: play too short to say anything`);
    }
    t.diagnostic(`${name}: offence first observably different at ${ds.map((d) => (d.D < 0 ? 'never' : fmt(d.D * DT))).join(', ')} s; defence at ${ds.map((d) => (d.def < 0 ? 'never' : fmt(d.def * DT))).join(', ')} s`);
  }
});

test('rule 8c: a hidden route change on the far side does not move defenders who cannot have seen it yet', () => {
  // Stock play, natural quarterback: only X's route differs (comeback vs go). Same stem for 15 yd.
  const a = defaultPlay();
  const b = withRoute(defaultPlay(), 'X', 'go');
  for (const seed of seedList(5, 8950)) {
    const d = differences(record(a, seed), record(b, seed));
    assertNoEarlyReaction(d, `seed ${seed}`);
  }
});
