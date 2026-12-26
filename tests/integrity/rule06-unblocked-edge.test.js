// SIMULATION INTEGRITY RULE 6 (SPEC section 16):
//   "An unblocked edge rusher must create a genuine threat to the quarterback."
//
// Scenario: the demo play (4-man rush vs 5 linemen) with MAN protection spelled out block by block through the
// contract's `block: { rule: 'man', targetId }`:
//   BLOCKED   LT->RE, LG->DT1, C->DT1, RG->DT2, RT->LE         (every rusher has a blocker)
//   UNBLOCKED LT->RE, LG->DT1, C->DT1, RG->DT2, RT->DT2        (the right tackle doubles inside: nobody has the
//                                                               defensive end LE coming off the offence's right edge)
// The running back releases immediately into his route in both versions, so nobody is left to pick the end up.
// The ONLY difference between the two plays is which man the right tackle blocks.
//
// Controlled talent: the experiment needs a baseline in which the protection HOLDS (otherwise "blocked" and
// "unblocked" cannot be told apart), so both versions use a good offensive line (pass-block ratings 90) against an
// average four-man rush (rush ratings 75). The premise - the blocked version is mostly clean - is asserted.
// For (a)/(b) the quarterback must HOLD the ball, so that part runs as a "route lab": all five receivers run their
// routes wearing ineligible numbers, the quarterback has nobody to throw to (the rush cannot know that).
//
// "Genuine threat" is measured physically and by outcome, paired by seed:
//   (a) the free end gets home: with a quarterback who holds the ball he is within 1.5 yd of the quarterback (or of
//       the spot where the quarterback set up, if he fled) in under 2.5 s - a blocked end is nowhere near that;
//   (b) there is NO seed in which the quarterback is still standing comfortably in the pocket with the ball at 2.5 s;
//   (c) pressure arrives much earlier and the play is disrupted (sack, hit, throwaway, scramble or a clearly hurried
//       release) far more often than with the end blocked.
// A line-play model in which pressure is a clock or a dice roll unrelated to who is actually blocked cannot produce
// this contrast from a one-assignment change.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, OL_IDS, defaultPlay, clonePlay, routeLab, withRating, trace, eventTick, seedList, firstTick, mean, median, fraction, fmt, ticksOf,
} from './helpers.js';

const SEEDS = seedList(30, 6600);
const DEADLINE = ticksOf(2.5);
const HOME = 1.5; // yd: "gets home"

const RUSH_IDS = ['RE', 'LE', 'DT1', 'DT2'];
const ROUTE_IDS = ['X', 'Z', 'H', 'Y', 'RB'];

function protection(base, edgeBlocked) {
  let p = clonePlay(base);
  const man = (id, targetId) => {
    const q = p.offense.players.find((x) => x.id === id);
    q.role = 'block';
    q.block = { rule: 'man', targetId };
  };
  man('LT', 'RE');
  man('LG', 'DT1');
  man('C', 'DT1');
  man('RG', 'DT2');
  man('RT', edgeBlocked ? 'LE' : 'DT2');
  p.offense.protection.scheme = 'man';
  // The back is a pure receiver here: out immediately, away from the free rusher.
  const rb = p.offense.players.find((x) => x.id === 'RB');
  rb.role = 'route';
  rb.block = null;
  rb.route.releaseDelay = 0;
  p = withRating(p, OL_IDS, ['pbk', 'str', 'anc', 'awr', 'agi', 'ftw'], 90);
  p = withRating(p, RUSH_IDS, ['pmv', 'fmv', 'str', 'bsh', 'spd', 'acc'], 75);
  return p;
}

/** One play: when (if ever) the end LE gets home, and what became of the quarterback. */
function watch(play, seed) {
  const t = trace(play, seed, ['LE', 'QB']);
  const le = t.tr.LE;
  const qb = t.tr.QB;
  const setTick = eventTick(t.events, 'dropback_set');
  const spotTick = Math.min(t.n - 1, setTick >= 0 ? setTick : ticksOf(1.3));
  const spot = { x: qb.x[spotTick], y: qb.y[spotTick] };
  const toQb = (k) => Math.hypot(le.x[k] - qb.x[k], le.y[k] - qb.y[k]);
  const toSpot = (k) => Math.hypot(le.x[k] - spot.x, le.y[k] - spot.y);
  const scrambleTick = eventTick(t.events, 'scramble');
  const sackTick = eventTick(t.events, 'sack');
  // the quarterback stops "holding the ball in the pocket" at the first of: release, scramble, sack
  let goneTick = Infinity;
  for (const k of [t.releaseTick, scrambleTick, sackTick]) if (k >= 0 && k < goneTick) goneTick = k;
  // the ball is no longer in his hands (thrown, or he is down); a scramble still counts as holding the ball
  let ballGoneTick = Infinity;
  for (const k of [t.releaseTick, sackTick]) if (k >= 0 && k < ballGoneTick) ballGoneTick = k;
  const r = t.result || {};
  return {
    seed,
    homeTick: firstTick(0, t.n - 1, (k) => toQb(k) < HOME || (k >= spotTick && toSpot(k) < HOME)),
    closeTick: firstTick(0, t.n - 1, (k) => toQb(k) < 3),
    distAtDeadline: toQb(Math.min(DEADLINE, t.n - 1)),
    goneTick,
    ballGoneTick,
    releaseTick: t.releaseTick,
    sacked: !!r.sacked,
    sackedBy: sackTick >= 0 ? t.events.find((e) => e.type === 'sack').actor : null,
    qbHit: !!r.qbHit,
    throwaway: r.outcome === 'throwaway',
    scrambled: scrambleTick >= 0 || r.outcome === 'scramble',
    pressureTick: eventTick(t.events, 'pressure'),
    timeToPressure: r.timeToPressure,
    outcome: r.outcome,
    ticks: t.n,
  };
}

const never = (tick, n) => (tick >= 0 ? tick : n + 600);

test('rule 6a/b: with the ball held, the unblocked end is home in under 2.5 s and the quarterback is never comfortable', (t) => {
  const base = defaultPlay();
  const free = SEEDS.map((s) => watch(routeLab(protection(base, false), ROUTE_IDS), s));
  const blocked = SEEDS.map((s) => watch(routeLab(protection(base, true), ROUTE_IDS), s));
  const homeFree = free.map((r) => never(r.homeTick, r.ticks));
  const homeBlocked = blocked.map((r) => never(r.homeTick, r.ticks));
  t.diagnostic(`end gets home: unblocked median ${fmt(median(homeFree) * DT)} s (in < 2.5 s: ${fmt(100 * fraction(free, (r) => r.homeTick >= 0 && r.homeTick < DEADLINE), 0)} %), blocked in < 2.5 s: ${fmt(100 * fraction(blocked, (r) => r.homeTick >= 0 && r.homeTick < DEADLINE), 0)} %; ` +
    `distance to QB at 2.5 s: unblocked ${fmt(mean(free.map((r) => r.distAtDeadline)))} yd, blocked ${fmt(mean(blocked.map((r) => r.distAtDeadline)))} yd; unblocked outcomes ${JSON.stringify(tally(free.map((r) => r.outcome)))}`);

  // (a) Whenever the quarterback still had the ball in his hands when the end arrived (or never got rid of it
  // before 2.5 s), the end was home - on him, or on the spot he set up on if he ran from it - before 2.5 s.
  const held = free.filter((r) => r.ballGoneTick >= Math.min(DEADLINE, never(r.homeTick, r.ticks)));
  assert.ok(held.length >= free.length * 0.5, `the quarterback got rid of the ball before the rusher could arrive in ${free.length - held.length}/${free.length} seeds; cannot observe the free rusher`);
  for (const r of held) {
    assert.ok(r.homeTick >= 0 && r.homeTick < DEADLINE,
      `seed ${r.seed}: the quarterback held the ball but the unblocked end was not within ${HOME} yd of him (or his set spot) by 2.5 s (home tick ${r.homeTick}, ${fmt(r.distAtDeadline)} yd away at 2.5 s)`);
  }
  // (b) No comfortable pocket: in EVERY seed, by 2.5 s the end is home, or the quarterback has been forced to
  // throw / flee / go down.
  for (const r of free) {
    const comfortable = !(r.homeTick >= 0 && r.homeTick < DEADLINE) && r.goneTick >= DEADLINE;
    assert.ok(!comfortable, `seed ${r.seed}: at 2.5 s the quarterback still stands in the pocket with the ball and the unblocked end is ${fmt(r.distAtDeadline)} yd away`);
  }
  // The same end, blocked, is not a free runner: he is home by 2.5 s in at most a quarter of the seeds, and on
  // average at least a second later.
  assert.ok(fraction(blocked, (r) => r.homeTick >= 0 && r.homeTick < DEADLINE) <= 0.25, 'a blocked end must not get home inside 2.5 s as a rule');
  assert.ok((mean(homeBlocked) - mean(homeFree)) * DT >= 1.0, `unblocked the end gets home only ${fmt((mean(homeBlocked) - mean(homeFree)) * DT)} s earlier than blocked`);
  // Paired: the free end is closer to the quarterback at 2.5 s (or at the end of the play) in nearly every seed.
  assert.ok(fraction(free, (r, i) => never(r.closeTick, r.ticks) < never(blocked[i].closeTick, blocked[i].ticks)) >= 0.9, 'the unblocked end must close to 3 yd earlier than the blocked end in (almost) every seed');
});

test('rule 6c: the unblocked end wrecks the play - earlier pressure and far more sacks / hits / throwaways / scrambles', (t) => {
  const base = defaultPlay(); // the stock quarterback this time
  const free = SEEDS.map((s) => watch(protection(base, false), s));
  const blocked = SEEDS.map((s) => watch(protection(base, true), s));
  const cap = (r) => (r.timeToPressure === null || r.timeToPressure === undefined ? 4.0 : Math.min(4.0, r.timeToPressure));
  const ttpFree = mean(free.map(cap));
  const ttpBlocked = mean(blocked.map(cap));
  const hardDisrupt = (r) => r.sacked || r.qbHit || r.throwaway || r.scrambled;
  // "hurried": the ball came out at least 0.25 s earlier than in the same seed with the end blocked
  const disruptedFree = fraction(free, (r, i) => hardDisrupt(r) || (r.releaseTick >= 0 && blocked[i].releaseTick >= 0 && r.releaseTick <= blocked[i].releaseTick - ticksOf(0.25)));
  const disruptedBlocked = fraction(blocked, hardDisrupt);
  const sackFree = fraction(free, (r) => r.sacked);
  const sackBlocked = fraction(blocked, (r) => r.sacked);
  t.diagnostic(`time to pressure: unblocked ${fmt(ttpFree)} s vs blocked ${fmt(ttpBlocked)} s (no pressure counted as 4.0 s); disrupted ${fmt(100 * disruptedFree, 0)} % vs ${fmt(100 * disruptedBlocked, 0)} %; sacks ${fmt(100 * sackFree, 0)} % vs ${fmt(100 * sackBlocked, 0)} %`);

  // Premise: the baseline protection holds - the blocked version is a mostly clean pocket.
  assert.ok(disruptedBlocked <= 0.4, `premise: with every rusher blocked by a good line the play was still disrupted in ${fmt(100 * disruptedBlocked, 0)} % of seeds`);
  // Pressure is logged in (nearly) every unblocked play, and early: a free runner needs well under 2 s.
  assert.ok(fraction(free, (r) => r.timeToPressure !== null && r.timeToPressure !== undefined && r.timeToPressure < 2.0) >= 0.9, 'the unblocked end must register as pressure inside 2.0 s in (almost) every seed');
  assert.ok(ttpBlocked - ttpFree >= 0.7, `time to pressure dropped by only ${fmt(ttpBlocked - ttpFree)} s when the end was left unblocked`);
  // The play is disrupted in the large majority of seeds, far more often than with him blocked.
  assert.ok(disruptedFree >= 0.85, `the unblocked end disrupted only ${fmt(100 * disruptedFree, 0)} % of plays`);
  assert.ok(disruptedFree - disruptedBlocked >= 0.4, `disruption rate ${fmt(100 * disruptedFree, 0)} % unblocked vs ${fmt(100 * disruptedBlocked, 0)} % blocked: not a sharp rise`);
  assert.ok(sackFree >= sackBlocked, 'leaving the end unblocked must not reduce sacks');
  // And when there is a sack in the unblocked version, it is (mostly) the free man who gets it.
  const sacks = free.filter((r) => r.sacked);
  if (sacks.length >= 5) assert.ok(fraction(sacks, (r) => r.sackedBy === 'LE') >= 0.7, 'the sacks must come from the unblocked end');
});

// ---- 6d (Phase-2 audit): OUTCOMES. The gates above can be satisfied by "pressure" bookkeeping; this one cannot.
// The stock (average) quarterback, 120 seeds, either end left unblocked: the offence must be WORSE off - fewer yards
// per play (sacks count as losses, incompletions and throwaways as zero) - and the free man must physically get to
// the quarterback (sack, hit as / just after he throws, or a throwaway forced) on most plays. From the blind side,
// where the quarterback sees him late, a real share of the plays must end in a sack or with the ball thrown away.
function protectionFree(base, freeId) {
  let p = protection(base, true);
  if (freeId === 'LE') p = protection(base, false);
  else if (freeId === 'RE') {
    const lt = p.offense.players.find((x) => x.id === 'LT');
    lt.block = { rule: 'man', targetId: 'DT1' };
  }
  return p;
}

function outcomes(play, seeds) {
  let yards = 0;
  let reached = 0;
  let sacks = 0;
  let lost = 0;
  for (const seed of seeds) {
    const r = trace(play, seed, ['QB']).result || {};
    yards += r.outcome === 'complete' || r.outcome === 'sack' || r.outcome === 'scramble' ? r.yards || 0 : 0;
    if (r.sacked || r.qbHit || r.outcome === 'throwaway' || r.outcome === 'sack') reached++;
    if (r.outcome === 'sack') sacks++;
    if (r.outcome === 'sack' || r.outcome === 'throwaway') lost++;
  }
  const n = seeds.length;
  return { ypp: yards / n, reached: reached / n, sacks: sacks / n, lost: lost / n };
}

test('rule 6d: an unblocked end makes the offence worse - fewer yards per play, and he gets to the quarterback', (t) => {
  const seeds = seedList(120, 6900);
  const base = defaultPlay();
  const blocked = outcomes(protectionFree(base, null), seeds);
  const le = outcomes(protectionFree(base, 'LE'), seeds);
  const re = outcomes(protectionFree(base, 'RE'), seeds);
  t.diagnostic(`yards per play: blocked ${fmt(blocked.ypp)}, LE free ${fmt(le.ypp)}, RE (blind side) free ${fmt(re.ypp)}; reached the QB ${fmt(100 * blocked.reached, 0)} / ${fmt(100 * le.reached, 0)} / ${fmt(100 * re.reached, 0)} %; sack or throwaway ${fmt(100 * blocked.lost, 0)} / ${fmt(100 * le.lost, 0)} / ${fmt(100 * re.lost, 0)} %; sacks ${fmt(100 * blocked.sacks, 0)} / ${fmt(100 * le.sacks, 0)} / ${fmt(100 * re.sacks, 0)} %`);
  assert.ok(blocked.reached <= 0.15, `premise: with everybody blocked the quarterback was still reached on ${fmt(100 * blocked.reached, 0)} % of plays`);
  for (const [name, r] of [['LE', le], ['RE', re]]) {
    assert.ok(r.ypp <= blocked.ypp - 0.25, `${name} unblocked: ${fmt(r.ypp)} yd per play vs ${fmt(blocked.ypp)} blocked - the offence is not worse off`);
    assert.ok(r.reached >= 0.6, `${name} unblocked reached the quarterback (sack / hit / forced throwaway) on only ${fmt(100 * r.reached, 0)} % of plays`);
    assert.ok(r.sacks >= blocked.sacks, `${name} unblocked: fewer sacks than blocked`);
  }
  assert.ok(re.lost >= 0.15, `blind side unblocked: only ${fmt(100 * re.lost, 0)} % of plays ended in a sack or a throwaway`);
  // (strictly more sacks; the size of the sack share is a known calibration gap - see notes/phase2-audit.md, finding 29)
  assert.ok(re.sacks > blocked.sacks, `blind side unblocked: sack rate ${fmt(100 * re.sacks, 1)} % (blocked ${fmt(100 * blocked.sacks, 1)} %)`);
  assert.ok(re.ypp <= blocked.ypp - 1.0, `blind side unblocked costs only ${fmt(blocked.ypp - re.ypp)} yd per play`);
});

function tally(list) {
  const out = {};
  for (const k of list) out[k] = (out[k] || 0) + 1;
  return out;
}
