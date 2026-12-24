// SIMULATION INTEGRITY RULE 2 (SPEC section 16):
//   "Faster receivers must demonstrate meaningful speed advantages without automatically defeating every defender."
//
// Scenario: the split end X runs a go route against a corner in OFF-MAN coverage with a 7 yd cushion (the classic
// "can he run by him" picture). Everything is identical between the compared plays except the Speed rating of the
// receiver (or of the corner), and comparisons are PAIRED BY SEED: the same seed gives every other player the same
// per-play variance, and both plays are sampled on the same tick, before either quarterback has released the ball
// (after the release defenders legitimately play the ball instead of the man). To keep the ball in his hand for the
// three seconds a vertical route needs, the play is a "route lab": the receiver wears an ineligible number and
// everybody else stays in to block, so the quarterback has no throw - the corner, who only sees a receiver running
// at him, cannot know that.
//
// Metrics, all from true positions:
//   lead       = receiver.x - corner.x  (yards the receiver is BEHIND the corner; > 0 means the corner is beaten deep,
//                < 0 means the corner is still on top of the route)
//   separation = straight-line distance between the two
//   downfield  = receiver.x - line of scrimmage
//
// What must hold:
//   (a) meaningful advantage: a 99-speed receiver is further downfield than a 70-speed one and has eaten clearly
//       more of the same corner's cushion (lead larger by >= 0.8 yd on average, and larger in >= 80 % of seeds);
//   (b) no automatic win: against a corner who is just as fast and an elite man defender, the 99-speed receiver does
//       NOT get behind him (lead <= 1 yd) in the large majority of seeds - speed is relative, not a trump card;
//   (c) no automatic loss of coverage either: the slow receiver is still covered - the corner stays on top of him and
//       within the cushion he started with, he does not wander off because the receiver is "not a threat";
//   (d) the corner's own speed matters the same way: a slow corner gives up more of the lead than a fast one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, defaultPlay, slowQb, routeLab, withRoute, withAttr, withOverride, trace, lastHeldTick, seedList, mean, median, fraction, fmt, ticksOf,
} from './helpers.js';

const SEEDS = seedList(30, 2200);
const SAMPLE_TICK = ticksOf(3.0);
const MIN_SAMPLE_TICK = ticksOf(2.4); // a pair sampled earlier than this says nothing about a vertical route
const CUSHION = 6;

function matchup(wrSpd, cbAttrs) {
  let p = slowQb(defaultPlay({ defense: { coverageId: 'cover1' } }));
  p = routeLab(withRoute(p, 'X', 'go'), ['X']);
  p = withAttr(p, 'X', { spd: wrSpd, acc: 88 });
  p = withOverride(p, 'CB1', { type: 'man', targetId: 'X', technique: 'off', leverage: 'inside', cushion: CUSHION });
  p = withAttr(p, 'CB1', cbAttrs);
  return p;
}

const SOLID_CB = { spd: 86, acc: 88, agi: 86, mcv: 82, rcv: 80, rea: 80, prc: 78, rrc: 78 };
const ELITE_CB = { spd: 99, acc: 97, agi: 95, mcv: 99, rcv: 97, rea: 95, prc: 95, rrc: 95 };
const SLOW_CB = { ...SOLID_CB, spd: 70 };

/** Paired samples of two matchups on the same pre-release tick. Returns rows { seed, tick, a: {...}, b: {...} }. */
function paired(playA, playB) {
  const rows = [];
  for (const seed of SEEDS) {
    const ta = trace(playA, seed, ['X', 'CB1'], 3.2);
    const tb = trace(playB, seed, ['X', 'CB1'], 3.2);
    const tick = Math.min(SAMPLE_TICK, lastHeldTick(ta), lastHeldTick(tb));
    const at = (t) => {
      const x = t.tr.X;
      const c = t.tr.CB1;
      return {
        lead: x.x[tick] - c.x[tick],
        separation: Math.hypot(x.x[tick] - c.x[tick], x.y[tick] - c.y[tick]),
        downfield: x.x[tick] - t.losX,
      };
    };
    rows.push({ seed, tick, a: at(ta), b: at(tb) });
  }
  return rows;
}

function usable(rows) {
  const ok = rows.filter((r) => r.tick >= MIN_SAMPLE_TICK);
  assert.ok(ok.length >= rows.length * 0.7,
    `only ${ok.length}/${rows.length} seeds kept the ball in the quarterback's hand for ${MIN_SAMPLE_TICK * DT} s; cannot judge a vertical route`);
  return ok;
}

test('rule 2a: a 99-speed receiver gains a meaningful advantage over a 70-speed one against the same corner', (t) => {
  const rows = usable(paired(matchup(99, SOLID_CB), matchup(70, SOLID_CB)));
  const dDown = rows.map((r) => r.a.downfield - r.b.downfield);
  const dLead = rows.map((r) => r.a.lead - r.b.lead);
  t.diagnostic(`sample tick median ${median(rows.map((r) => r.tick))}; downfield 99: ${fmt(mean(rows.map((r) => r.a.downfield)))} yd vs 70: ${fmt(mean(rows.map((r) => r.b.downfield)))} yd; lead 99: ${fmt(mean(rows.map((r) => r.a.lead)))} vs 70: ${fmt(mean(rows.map((r) => r.b.lead)))} yd`);
  // Raw speed: 1.2 yd/s of top speed over 3 s is 2+ yd of ground once both are up to speed.
  assert.ok(mean(dDown) >= 1.5, `the 99-speed receiver is only ${fmt(mean(dDown))} yd further downfield than the 70-speed one`);
  assert.equal(fraction(dDown, (d) => d > 0.5), 1, 'the faster receiver must be further downfield in every seed');
  // Speed advantage against the defender: he eats more of the same corner's cushion.
  assert.ok(mean(dLead) >= 0.8, `the 99-speed receiver gained only ${fmt(mean(dLead))} yd of lead on the corner over the 70-speed one (need >= 0.8)`);
  assert.ok(fraction(dLead, (d) => d > 0.2) >= 0.8, `the faster receiver had the better lead in only ${fmt(100 * fraction(dLead, (d) => d > 0.2), 0)} % of seeds`);
});

test('rule 2b: 99 speed does not automatically beat a corner who is just as fast and plays elite off-man', (t) => {
  const rows = usable(paired(matchup(99, ELITE_CB), matchup(99, SOLID_CB)));
  const leadElite = rows.map((r) => r.a.lead);
  const sepElite = rows.map((r) => r.a.separation);
  t.diagnostic(`99 WR vs elite corner: lead mean ${fmt(mean(leadElite))} yd (max ${fmt(Math.max(...leadElite))}), separation median ${fmt(median(sepElite))} yd; vs solid corner lead mean ${fmt(mean(rows.map((r) => r.b.lead)))} yd`);
  // Not behind him: the corner is still on top (lead <= 1 yd) in the large majority of seeds ...
  assert.ok(fraction(leadElite, (l) => l <= 1.0) >= 0.85, `the 99-speed receiver got more than 1 yd behind an equally fast elite corner in ${fmt(100 * fraction(leadElite, (l) => l > 1.0), 0)} % of seeds`);
  // ... and never runs away from him.
  assert.ok(Math.max(...leadElite) <= 3.0, `worst case the receiver was ${fmt(Math.max(...leadElite))} yd behind the elite corner`);
  // The elite corner is in the receiver's neighbourhood, not merely deep: within the cushion he lined up with.
  assert.ok(median(sepElite) <= CUSHION + 1, `the elite corner's median distance to the receiver is ${fmt(median(sepElite))} yd`);
});

test('rule 2c: a slow receiver is still covered - the corner stays on top and close', (t) => {
  const rows = usable(paired(matchup(70, SOLID_CB), matchup(99, SOLID_CB)));
  const lead = rows.map((r) => r.a.lead);
  const sep = rows.map((r) => r.a.separation);
  t.diagnostic(`70 WR vs solid corner: lead mean ${fmt(mean(lead))} yd, separation median ${fmt(median(sep))} yd (max ${fmt(Math.max(...sep))})`);
  assert.ok(fraction(lead, (l) => l <= 0.5) >= 0.9, `a 70-speed receiver got behind an 86-speed corner in ${fmt(100 * fraction(lead, (l) => l > 0.5), 0)} % of seeds`);
  // Covered means the defender is still relating to him: no further away than the cushion he started with (+1.5 yd).
  assert.ok(fraction(sep, (s) => s <= CUSHION + 1.5) >= 0.9, `the corner drifted more than ${CUSHION + 1.5} yd from a slow receiver in ${fmt(100 * fraction(sep, (s) => s > CUSHION + 1.5), 0)} % of seeds`);
});

test('rule 2d: the defender\'s speed matters too - a slow corner surrenders more of the lead than a fast one', (t) => {
  const rows = usable(paired(matchup(99, SLOW_CB), matchup(99, ELITE_CB)));
  const d = rows.map((r) => r.a.lead - r.b.lead);
  t.diagnostic(`99 WR lead vs 70-speed corner ${fmt(mean(rows.map((r) => r.a.lead)))} yd, vs 99-speed elite corner ${fmt(mean(rows.map((r) => r.b.lead)))} yd`);
  assert.ok(mean(d) >= 1.0, `a 70-speed corner gave up only ${fmt(mean(d))} yd more lead than a 99-speed elite corner`);
  assert.ok(fraction(d, (x) => x > 0) >= 0.85, `the slow corner was worse in only ${fmt(100 * fraction(d, (x) => x > 0), 0)} % of seeds`);
});
