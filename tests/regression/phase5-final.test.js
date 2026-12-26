// Phase 5 - final pass. Tests for the mechanisms the final engineer added after the two verifier passes
// (notes/phase5-final.md, DECISIONS.md "Phase 5 - final pass"). Every threshold sits between the value measured on
// the tree BEFORE the fix and the value measured after it, on the seeds used here (both in the comments), so each
// test pins a mechanism and its direction, not a decimal.

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlay, defaultPlay } from '../../src/offense/playbuilder.js';
import { runPlayLight } from '../../src/sim/engine.js';
import { hashSeed } from '../../src/core/rng.js';
import {
  HIGH_LOW_NEEDS_CONFLICT, HIGH_LOW_CONFLICT_YD, HIGH_LOW_CLOSING_MARGIN,
  HOT_BREAKLESS_ON_STEM, PUMP_ON_COLLAPSE, PUMP_COMP_DROP,
} from '../../src/sim/qbBrain.js';
import { ABSENT_KEEPS_READING } from '../../src/sim/matchRules.js';
import { DL_STAYS_DECLARED } from '../../src/sim/linePlay.js';

const SEED0 = 1000;

function cell(formationId, conceptId, coverageId, n) {
  const play = buildPlay({ formationId, conceptId, defense: { coverageId } });
  const o = { n, yards: 0, sacks: 0, ints: 0, complete: 0, yac: 0, targets: {}, noConflict: 0, farKey: 0, hotSeamEarly: 0, backTaken: 0, rules: {} };
  for (let s = SEED0; s < SEED0 + n; s++) {
    const r = runPlayLight(play, s);
    const x = r.result;
    o.yards += x.yards || 0;
    if (x.outcome === 'sack') o.sacks++;
    if (x.outcome === 'interception') o.ints++;
    if (x.outcome === 'complete') {
      o.complete++;
      o.yac += x.yac || 0;
    }
    if (x.targetId) o.targets[x.targetId] = (o.targets[x.targetId] || 0) + 1;
    for (const e of r.events) {
      if (e.type === 'read_progress' && e.data && e.data.rule === 'no_conflict') o.noConflict++;
      if (e.type === 'read_progress' && e.data && e.data.sinks !== undefined) {
        o.rules[e.data.rule] = (o.rules[e.data.rule] || 0) + 1;
        // a key far from both catch points never decides by his feet or by where he stands
        if (Math.min(e.data.nowHigh, e.data.nowLow) > 18 && e.data.rule !== 'no_conflict') o.farKey++;
        assert.ok(/his feet are taking him|he has not declared, so by where he stands|he is out of it/.test(e.text), `the high-low text names the rule that decided: ${e.text}`);
        assert.ok((e.data.rule === 'feet') === /his feet are taking him/.test(e.text), 'text and data agree on the rule');
        assert.ok((e.data.rule === 'no_conflict') === /he is out of it/.test(e.text), 'text and data agree on the rule');
        if (e.data.rule === 'no_conflict') assert.equal(e.data.sinks, true, 'with nobody on the short route the low throw is the read');
      }
      if (e.type === 'throw_commit' && e.data && e.data.how === 'hot' && e.t < 1.5 && e.target === 'Y') o.hotSeamEarly++;
      if (e.type === 'recognition' && e.data && e.data.rule === 'q_apex' && e.data.receiver === 'RB') o.backTaken++;
    }
  }
  o.ypp = o.yards / n;
  o.yacPer = o.yac / Math.max(1, o.complete);
  return o;
}

test('constants: the final-pass mechanisms are on, with the documented values', () => {
  assert.equal(HIGH_LOW_NEEDS_CONFLICT, true);
  assert.equal(HIGH_LOW_CONFLICT_YD, 6);
  assert.equal(HIGH_LOW_CLOSING_MARGIN, 0.6);
  assert.equal(HOT_BREAKLESS_ON_STEM, true);
  assert.equal(PUMP_ON_COLLAPSE, true);
  assert.equal(PUMP_COMP_DROP, 0.2);
  assert.equal(ABSENT_KEEPS_READING, true);
  assert.equal(DL_STAYS_DECLARED, true);
});

test('high-low: a key who is not between the two routes does not decide the read (Drive v Cover 2 Man is not a sack fest)', () => {
  // before (key = the free safety about 20 yd from both catch points, read by his feet as "squats on the short
  // route"): 23 sacks in 80, dig 47 targets / drag 7. after: 4 sacks, drag 76 / dig 0, every read 'no_conflict'.
  const c = cell('gun_trips_r', 'drive', 'cover2_man', 80);
  assert.ok(c.sacks <= 10, `sacks ${c.sacks} of 80`);
  assert.equal(c.farKey, 0, 'no high-low decision is read off the feet of a defender more than 18 yd from both catch points (the safety was 19-23)');
  assert.ok(c.noConflict >= 60, `the out-of-conflict key is recognised (${c.noConflict} of 80 reads)`);
  assert.ok((c.targets.Z || 0) > 3 * (c.targets.H || 0), `the drag is the throw against two-man (Z ${c.targets.Z}, H ${c.targets.H})`);
});

test('high-low: a key who IS between the two routes is still read from his feet (Smash v Cover 2, Drive v Cover 3)', () => {
  // Smash v Cover 2: the flat corner sits between the hitch and the corner route - feet / distance reads, as before.
  const s = cell('gun_2x2', 'smash', 'cover2', 40);
  assert.ok((s.rules.feet || 0) + (s.rules.distance || 0) >= 30, `Smash v Cover 2 keyed reads: ${JSON.stringify(s.rules)}`);
  assert.equal(s.farKey, 0);
  // the rule never produces "squats" from a defender who is out of it
  const d = cell('gun_trips_r', 'drive', 'cover2', 40);
  assert.equal(d.farKey, 0);
  assert.ok(d.sacks <= 8, `Drive v Cover 2: ${d.sacks} sacks of 40`);
});

test('hot throws: a seam with no break is not thrown hot at the back of the runner\'s helmet (Four Verticals v Cover 0 blitz)', () => {
  // before: 41 hot throws to the seam (Y) before 1.5 s in 80 snaps, 23 interceptions. after: 0 and 8.
  const c = cell('gun_2x2', 'four_verticals', 'cover0_blitz', 80);
  assert.equal(c.hotSeamEarly, 0, 'no hot throw to the seam before the play has him looking (minTime 1.5 s)');
  assert.ok(c.ints <= 15, `interceptions ${c.ints} of 80`);
});

test('quarters solo check: the weak apex reads from his hook - the back to the flat or the first crosser is his', () => {
  // before (the "no #2" pre-snap check ended his read for good): Sail 19.3 yd/play with 16.1 yd after the catch, Flood
  // 17.6 / 16.2, Drive 12.3 / 12.9 (the drag ran through the weak hook untouched), Dagger 11.1 / 7.3; the back never
  // taken (0 recognition events in 80 snaps). after: Sail 5.8 / 3.2, Flood 4.0 / 1.7, Drive 6.1 / 5.1, Dagger 8.3 /
  // 4.9; the back taken on 80 of 80 Sail snaps. All four together: taking the back unconditionally fixed Sail and
  // Flood and sent Dagger to 16.6 on the verifier's seeds - the hole just moved to the crosser.
  const sail = cell('gun_trips_r', 'sail', 'quarters_match', 80);
  const flood = cell('gun_trips_r', 'flood', 'quarters_match', 80);
  const drive = cell('gun_trips_r', 'drive', 'quarters_match', 80);
  const dagger = cell('gun_trips_r', 'dagger', 'quarters_match', 80);
  assert.ok(sail.ypp < 12, `Sail ${sail.ypp.toFixed(1)} yd/play`);
  assert.ok(sail.yacPer < 9, `Sail yards after the catch ${sail.yacPer.toFixed(1)}`);
  assert.ok(sail.backTaken >= 60, `the weak apex takes the back on Sail (${sail.backTaken} of 80)`);
  assert.ok(flood.ypp < 11, `Flood ${flood.ypp.toFixed(1)} yd/play`);
  assert.ok(drive.yacPer < 9, `Drive yards after the catch ${drive.yacPer.toFixed(1)} (the crosser is met in the weak hook)`);
  assert.ok(dagger.ypp < 10, `Dagger ${dagger.ypp.toFixed(1)} yd/play (the crosser is covered too)`);
});

test('the shipped demo seed is a completion, and an outlet throw whose window closes during the motion is pulled down', () => {
  // before: seed 12345 was an interception by the strong safety returned for a touchdown (an outlet throw committed
  // at 87% / 1%, released 0.55 s later at 58% / 8%). The simulation was not tuned to the seed: the pull-down applies
  // to every outlet throw.
  const r = runPlayLight(defaultPlay(), 12345);
  assert.equal(r.result.outcome, 'complete', `demo seed: ${r.result.outcome}`);
  assert.ok(r.result.yards > 0);
  const pulled = r.events.find((e) => e.type === 'window_closed' && /has closed during his motion/.test(e.text));
  assert.ok(pulled, 'the pull-down is in the decision log');
  // every read he leaves is logged: no read_start is followed by another without a reject / progress / throw between
  let open = null;
  for (const e of r.events) {
    if (e.type === 'read_start') {
      if (open) assert.ok(open.closed, `he left ${open.target} at ${e.t}s with nothing in the log`);
      open = { target: e.target, closed: false };
    } else if (open && ['read_reject', 'read_progress', 'lane_blocked', 'throw_commit', 'window_closed'].includes(e.type)) open.closed = true;
  }
});

test('D-line Reaction is not backwards: a slow-reacting line does not get more pressure than a quick one', () => {
  // 4 concepts x 4 coverages x 25 seeds = 400 paired snaps per level. before: Reaction 25 -> 249 pressures and 36
  // sacks, 50 -> 88 / 9, 99 -> 99 / 7 (a lineman still in his stance at 0.6 s stopped counting as a rusher and his
  // blocker's clock on him restarted). after: 90 / 5, 91 / 6, 107 / 10.
  const COVS = ['cover1', 'cover3', 'cover2', 'quarters_match'];
  const PLAYS = [['gun_trips_r', 'dagger'], ['gun_2x2', 'four_verticals'], ['gun_trips_r', 'levels'], ['gun_2x2', 'smash']];
  const at = (rea) => {
    let press = 0;
    let sacks = 0;
    for (const [f, c] of PLAYS) {
      for (const cov of COVS) {
        const play = buildPlay({ formationId: f, conceptId: c, defense: { coverageId: cov } });
        for (const p of play.defense.players) if (p.pos === 'DE' || p.pos === 'DT') p.attrs.rea = rea;
        for (let s = 0; s < 25; s++) {
          const r = runPlayLight(play, hashSeed(4343, c, cov, s)).result;
          if (r.pressured) press++;
          if (r.outcome === 'sack') sacks++;
        }
      }
    }
    return { press, sacks };
  };
  const lo = at(25);
  const mid = at(50);
  const hi = at(99);
  assert.ok(lo.press <= hi.press, `pressures at Reaction 25 / 99: ${lo.press} / ${hi.press}`);
  assert.ok(lo.press <= 1.25 * mid.press, `pressures at Reaction 25 / 50: ${lo.press} / ${mid.press}`);
  assert.ok(lo.sacks <= hi.sacks + 6, `sacks at Reaction 25 / 99: ${lo.sacks} / ${hi.sacks}`);
});
