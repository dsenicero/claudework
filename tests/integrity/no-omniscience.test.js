// STRUCTURAL INTEGRITY TEST: NO OMNISCIENCE (Phase-2 audit; SPEC section 16, ARCHITECTURE hard rule 2).
//
// Differential experiments over EVERY shipped coverage. Two plays are run with the same seed. They are identical in
// everything one side can perceive and differ only in data that side has no way of seeing:
//
//   (A) hidden OFFENSIVE data -> the defence. Perturbed: the quarterback's progression order, his plan sliders
//       (aggressiveness / risk), his accuracy ratings, the receivers' hands, the later shape of a route that shares its
//       stem, the route of a receiver on the far side.
//       D   = first frame at which anything the defence can legitimately perceive differs: an offensive player's
//             x / y / vx / vy / heading, his public body language (locked up with a defender, on the ground, in the
//             throwing motion, turned for a ball in the air), the ball, the quarterback's look point.
//       def = first frame at which any defender's x / y / vx / vy / heading differs.
//       Required: def is never earlier than D + REACTION_FLOOR (0.1 s, strictly below the fastest reaction the
//       attribute model can produce); if the offence never looks different, no defender may ever move differently.
//
//   (B) hidden DEFENSIVE data -> the quarterback. Perturbed: a defender's post-snap assignment with the alignment
//       unchanged, the defenders' ball skills / tackling / hitting ratings (nothing he can see before contact).
//       D   = first frame at which any defender's physical state or body language differs;
//       qb  = first frame at which the quarterback's own body, his eyes (look point), his throwing motion or the
//             ball differs.
//       Required: qb is never earlier than D + REACTION_FLOOR, and the pre-snap read (made from alignments only)
//       is word-for-word the same.
//
// The floor is the same on every coverage and every perturbation. Nothing here inspects private brain state: only
// recordings and public events.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COVERAGE_IDS } from '../../src/defense/coverages.js';
import {
  DT, defaultPlay, withCoverage, withProgression, withQbPlan, withRating, withRoute, withOverride, parkedZone, defPlayer,
  receiverIds, coverageIdsOf, runPlay, seedList, fmt,
} from './helpers.js';

const REACTION_FLOOR_TICKS = 6; // 0.1 s
const OFFENSE = 11;
const PHYS = 5; // x, y, vx, vy, heading
const SEEDS = seedList(3, 16100);

/** Public body language carried by a frame: locked up / down / throwing motion / turned for the ball. */
function bodyLanguage(rec, frame, idx) {
  const k = idx * rec.meta.stride;
  const st = rec.meta.states[frame.p[k + 5]];
  return (frame.p[k + 6] >= 0 ? 1 : 0) | (st === 'down' ? 2 : 0) | (st === 'qb_windup' ? 4 : 0) | (st === 'track_ball' ? 8 : 0);
}

/** The comparison covers the live play: once a pass has hit the ground (loose / dead ball) the whistle has gone. */
function whistled(rec, frame) {
  const st = rec.meta.ballStates[frame.ball[3]];
  return st === 'loose' || st === 'dead';
}

/** First frame at which the group [from, to) differs in anything an opponent can perceive (plus the ball). */
function firstPerceivableDifference(recA, recB, from, to, withBallAndEyes) {
  const n = Math.min(recA.frames.length, recB.frames.length);
  const stride = recA.meta.stride;
  for (let t = 0; t < n; t++) {
    const fa = recA.frames[t];
    const fb = recB.frames[t];
    for (let i = from; i < to; i++) {
      const k = i * stride;
      for (let f = 0; f < PHYS; f++) if (fa.p[k + f] !== fb.p[k + f]) return t;
      if (bodyLanguage(recA, fa, i) !== bodyLanguage(recB, fb, i)) return t;
    }
    if (withBallAndEyes) {
      for (let f = 0; f < 4; f++) if (fa.ball[f] !== fb.ball[f]) return t;
      if (fa.qb.lookX !== fb.qb.lookX || fa.qb.lookY !== fb.qb.lookY) return t;
    }
  }
  return -1;
}

/** First frame at which the quarterback's body, eyes, throwing motion or the ball differ. */
function firstQuarterbackDifference(recA, recB) {
  const qi = recA.meta.playerIds.indexOf('QB');
  const n = Math.min(recA.frames.length, recB.frames.length);
  const k = qi * recA.meta.stride;
  for (let t = 0; t < n; t++) {
    const fa = recA.frames[t];
    const fb = recB.frames[t];
    // His decisions end when the ball leaves his hand: the comparison runs through the first frame of the flight.
    if (t > 0 && (recA.meta.ballStates[recA.frames[t - 1].ball[3]] === 'air' || recB.meta.ballStates[recB.frames[t - 1].ball[3]] === 'air')) return -1;
    if (whistled(recA, fa) || whistled(recB, fb)) return -1;
    // (a quarterback being hit or grabbed is moved by the contact physics, not by what he knows)
    const touched = inContact(recA, fa, qi) || inContact(recB, fb, qi);
    if (!touched) {
      for (let f = 0; f < PHYS; f++) if (fa.p[k + f] !== fb.p[k + f]) return t;
      if (recA.meta.states[fa.p[k + 5]] !== recB.meta.states[fb.p[k + 5]]) return t;
    }
    // the ball: WHEN it leaves his hand and who has it (its flight is execution physics - a passer crowded or hit
    // as he lets it go - not knowledge)
    if (fa.ball[3] !== fb.ball[3] || fa.ball[4] !== fb.ball[4]) return t;
    if (fa.qb.lookX !== fb.qb.lookX || fa.qb.lookY !== fb.qb.lookY) return t;
  }
  return -1;
}

const CONTACT_YD = 1.6;

/** Is player `idx` in physical contact in this frame: locked up, or within arm's reach of any opponent? */
function inContact(rec, frame, idx) {
  const stride = rec.meta.stride;
  const k = idx * stride;
  if (frame.p[k + 6] >= 0) return true;
  const from = idx < OFFENSE ? OFFENSE : 0;
  for (let j = from; j < from + OFFENSE; j++) {
    const dx = frame.p[j * stride] - frame.p[k];
    const dy = frame.p[j * stride + 1] - frame.p[k + 1];
    if (dx * dx + dy * dy < CONTACT_YD * CONTACT_YD) return true;
  }
  return false;
}

/**
 * First frame at which a player of [from, to) who is NOT in physical contact (in either recording, in that frame or
 * the one before) moves differently. Bodies that touch push each other through the collision and blocking physics
 * with no perception involved, so contact is excluded: this is about what brains know.
 */
function firstBrainDifference(recA, recB, from, to) {
  const n = Math.min(recA.frames.length, recB.frames.length);
  const stride = recA.meta.stride;
  for (let t = 0; t < n; t++) {
    const fa = recA.frames[t];
    const fb = recB.frames[t];
    if (whistled(recA, fa) || whistled(recB, fb)) return -1;
    for (let i = from; i < to; i++) {
      const k = i * stride;
      let differs = false;
      for (let f = 0; f < PHYS; f++) if (fa.p[k + f] !== fb.p[k + f]) differs = true;
      if (!differs) continue;
      if (inContact(recA, fa, i) || inContact(recB, fb, i)) continue;
      if (t > 0 && (inContact(recA, recA.frames[t - 1], i) || inContact(recB, recB.frames[t - 1], i))) continue;
      return t;
    }
  }
  return -1;
}

function check(label, D, react) {
  assert.ok(D !== 0, `${label}: the two plays must look identical at the first frame`);
  if (D < 0) {
    assert.equal(react, -1, `${label}: nothing perceivable ever differed, yet the other side behaved differently at frame ${react}`);
    return;
  }
  assert.ok(react === -1 || react >= D + REACTION_FLOOR_TICKS,
    `${label}: behaviour differs at frame ${react} (${fmt(react * DT)} s) but the first perceivable difference is at frame ${D} (${fmt(D * DT)} s): information was used before it could be seen`);
}

// ---------------------------------------------------------------------------------------------------------------------
// (A) hidden offensive data -> the defence
// ---------------------------------------------------------------------------------------------------------------------

const OFFENSE_PERTURBATIONS = [
  ['first two reads swapped', (p) => withProgression(p, ['Z', 'H', 'X', 'RB']), (p) => withProgression(p, ['X', 'H', 'Z', 'RB'])],
  ['late reads swapped', (p) => withProgression(p, ['Z', 'H', 'X', 'RB']), (p) => withProgression(p, ['Z', 'H', 'RB', 'X'])],
  ['quarterback plan: cautious vs aggressive', (p) => withQbPlan(p, { aggressiveness: 0.1, riskTolerance: 0.1 }), (p) => withQbPlan(p, { aggressiveness: 0.95, riskTolerance: 0.95 })],
  ['quarterback accuracy 40 vs 95', (p) => withRating(p, 'QB', ['sac', 'mac', 'dac'], 40), (p) => withRating(p, 'QB', ['sac', 'mac', 'dac'], 95)],
  ['receivers\' hands 40 vs 95', (p) => withRating(p, receiverIds(p), ['cth', 'cit', 'ctc'], 40), (p) => withRating(p, receiverIds(p), ['cth', 'cit', 'ctc'], 95)],
  ['Z: go vs dig behind the same stem', (p) => withRoute(p, 'Z', 'go'), (p) => withRoute(p, 'Z', 'dig', { depth: 12 })],
  ['X: comeback vs go on the far side', (p) => p, (p) => withRoute(p, 'X', 'go')],
];

for (const [name, mkA, mkB] of OFFENSE_PERTURBATIONS) {
  test(`no omniscience (defence): ${name} - no defender on any coverage moves differently before he could have seen it`, (t) => {
    let compared = 0;
    let diverged = 0;
    for (const coverageId of COVERAGE_IDS) {
      const base = withCoverage(defaultPlay(), coverageId);
      const a = mkA(base);
      const b = mkB(base);
      for (const seed of SEEDS) {
        const ra = runPlay(a, { seed, record: true }).recording;
        const rb = runPlay(b, { seed, record: true }).recording;
        const D = firstPerceivableDifference(ra, rb, 0, OFFENSE, true);
        const def = firstBrainDifference(ra, rb, OFFENSE, 2 * OFFENSE);
        check(`${coverageId}, seed ${seed}`, D, def);
        compared++;
        if (D >= 0) diverged++;
      }
    }
    t.diagnostic(`${compared} play pairs over ${COVERAGE_IDS.length} coverages; the offence became perceivably different in ${diverged}`);
    assert.ok(compared >= COVERAGE_IDS.length * SEEDS.length);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// (B) hidden defensive data -> the quarterback
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A coverage defender whose post-snap job is changed without moving him before the snap: he keeps his alignment
 * spot and drops to a zone 6 yd deeper and 6 yd wider than where he stands instead of doing what the call says.
 * (Where the stock assignment already shows before the snap - a man defender shading his man - the pair is skipped.)
 */
function flipAssignment(play) {
  const ids = coverageIdsOf(play);
  const id = ['MIKE', 'WILL', 'NB', 'SS', 'FS'].find((x) => ids.includes(x)) || ids[0];
  const d = defPlayer(play, id);
  return withOverride(play, id, parkedZone(d.align.dx + 6, d.align.dy + 6, 3).assignment, { dx: d.align.dx, dy: d.align.dy });
}

const DEFENSE_PERTURBATIONS = [
  ['defenders\' ball skills 40 vs 95', (p) => withRating(p, coverageIdsOf(p), ['bsk', 'cth'], 40), (p) => withRating(p, coverageIdsOf(p), ['bsk', 'cth'], 95)],
  ['defenders\' tackling and hitting 40 vs 95', (p) => withRating(p, p.defense.players.map((d) => d.id), ['tak', 'oft', 'hit'], 40), (p) => withRating(p, p.defense.players.map((d) => d.id), ['tak', 'oft', 'hit'], 95)],
  ['one defender\'s assignment flipped behind the same alignment', (p) => p, flipAssignment],
];

for (const [name, mkA, mkB] of DEFENSE_PERTURBATIONS) {
  test(`no omniscience (quarterback): ${name} - his eyes, body and the ball do not change before the defence looks different`, (t) => {
    let compared = 0;
    let diverged = 0;
    for (const coverageId of COVERAGE_IDS) {
      const base = withCoverage(defaultPlay(), coverageId);
      const a = mkA(base);
      const b = mkB(base);
      for (const seed of SEEDS) {
        const ra = runPlay(a, { seed, record: true });
        const rb = runPlay(b, { seed, record: true });
        const D = firstPerceivableDifference(ra.recording, rb.recording, OFFENSE, 2 * OFFENSE, false);
        if (D === 0) continue; // (the perturbation moved somebody before the snap on this coverage: not a hidden change)
        const qb = firstQuarterbackDifference(ra.recording, rb.recording);
        check(`${coverageId}, seed ${seed}`, D, qb);
        const pa = ra.events.find((e) => e.type === 'presnap_read');
        const pb = rb.events.find((e) => e.type === 'presnap_read');
        assert.equal(pa && pa.text, pb && pb.text, `${coverageId}, seed ${seed}: the pre-snap read is made from alignments only`);
        compared++;
        if (D >= 0) diverged++;
      }
    }
    t.diagnostic(`${compared} play pairs over ${COVERAGE_IDS.length} coverages; the defence became perceivably different in ${diverged}`);
    assert.ok(compared >= COVERAGE_IDS.length * SEEDS.length * 0.6, `only ${compared} usable play pairs`);
  });
}
