// Phase 5 - quarterback repair. One test per mechanism that was kept (notes/phase5-qb.md, DECISIONS.md "Phase 5 -
// quarterback"). Direction tests run the same seeds on both sides of a comparison; the thresholds sit well inside
// the measured values (given in the comments) so that they pin the mechanism, not the last decimal.

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlay, clonePlay, DEFAULT_PLAY_SPEC } from '../../src/offense/playbuilder.js';
import { runPlayLight, runPlay } from '../../src/sim/engine.js';
import {
  WINDOW_LOOK, TIGHT_NEEDS_MIRROR, TIGHT_REL_SPEED, SMOOTH_LEVERAGE_RISK, VERTICAL_BY_ROUTE, PLACE_WITHIN_REACH, STICKS_TAIL,
} from '../../src/sim/qbEval.js';
import {
  HOLD_FIRST_READ, HOLD_AGGR, POST_BREAK_BEAT_SEC, CONFIRM_WINDOW, CLOCK_AWARE_PROGRESSION, QUICK_OUTLET, VERTICAL_CLEAR_BEAT,
  VERTICAL_CLEAR_SEC, STICKS_AWARE,
} from '../../src/sim/qbBrain.js';

const SEED0 = 3000;
const N = 100;

function play(o = {}) {
  const d = DEFAULT_PLAY_SPEC;
  const p = buildPlay({
    formationId: o.formation || d.formationId, personnel: d.personnel, conceptId: o.concept || d.conceptId,
    defense: { personnel: d.defense.personnel, frontId: d.defense.frontId, coverageId: o.coverage || 'cover3' },
    situation: Object.assign({}, d.situation, o.situation || {}), seed: d.seed,
  });
  if (o.qb) Object.assign(p.offense.qb, o.qb);
  return p;
}

// One batch -> counts. `cd` = the play's check-down receivers.
function batch(p, n = N, seed0 = SEED0) {
  const cd = p.offense.qb.progression.filter((r) => r.kind === 'checkdown').map((r) => r.targetId);
  const out = { n, thrown: 0, targets: {}, complete: {}, cd: 0, firstDowns: 0, sacks: 0, ints: 0, yards: 0, commits: {}, pulls: {}, backShoulder: {}, runs: [] };
  for (let s = seed0; s < seed0 + n; s++) {
    const run = runPlayLight(clonePlay(p), s);
    const r = run.result;
    out.runs.push(run);
    out.yards += r.yards;
    if (r.firstDown) out.firstDowns++;
    if (r.outcome === 'sack') out.sacks++;
    if (r.outcome === 'interception') out.ints++;
    if (r.targetId && r.outcome !== 'throwaway' && r.outcome !== 'sack' && r.outcome !== 'scramble') {
      out.thrown++;
      out.targets[r.targetId] = (out.targets[r.targetId] || 0) + 1;
      if (r.outcome === 'complete') out.complete[r.targetId] = (out.complete[r.targetId] || 0) + 1;
      if (cd.includes(r.targetId)) out.cd++;
    }
    for (const e of run.events) {
      if (e.type === 'throw_commit' && e.target) {
        out.commits[e.target] = (out.commits[e.target] || 0) + 1;
        if (e.data && e.data.throwType === 'back_shoulder') out.backShoulder[e.target] = (out.backShoulder[e.target] || 0) + 1;
      }
      if (e.type === 'window_closed' && /pulls the ball down/.test(e.text || '') && e.target) out.pulls[e.target] = (out.pulls[e.target] || 0) + 1;
    }
  }
  return out;
}
const of = (m, k) => m[k] || 0;

test('phase 5: the mechanisms are switched on and their constants are sane', () => {
  for (const [name, v] of Object.entries({ WINDOW_LOOK, TIGHT_NEEDS_MIRROR, SMOOTH_LEVERAGE_RISK, VERTICAL_BY_ROUTE, PLACE_WITHIN_REACH, STICKS_TAIL,
    HOLD_FIRST_READ, CONFIRM_WINDOW, CLOCK_AWARE_PROGRESSION, VERTICAL_CLEAR_BEAT, STICKS_AWARE })) assert.equal(v, true, name);
  assert.equal(QUICK_OUTLET, 'throw');
  assert.ok(TIGHT_REL_SPEED > 2 && TIGHT_REL_SPEED < 6);
  assert.ok(POST_BREAK_BEAT_SEC >= 0.4 && POST_BREAK_BEAT_SEC <= 0.6, 'the dig window shows 0.3-0.6 s after the break; a 0.3 s beat lost every dig against Cover 3');
  assert.ok(VERTICAL_CLEAR_SEC > 0.2 && VERTICAL_CLEAR_SEC <= 0.5);
  assert.ok(HOLD_AGGR > 0.5 && HOLD_AGGR < 0.65, 'a default plan (0.5) does not hold on early downs; offAggression 1 (blended 0.65) does');
});

// ---- defect 2: down and distance -----------------------------------------------------------------------------------
// Measured on these seeds (100): 1st & 10 Z 0 targets, check-down share 61%; 3rd & 12 Z 62 targets (45 complete),
// check-down share 22%, 63 first downs, 2 sacks. Before phase 5 (seeds 1000-1199): check-down share 79% on 3rd & 12,
// first downs 16%, Z 1 target of 200.
test('phase 5 sticks: on 3rd & 12 the quarterback reads the dig through its break instead of checking down', () => {
  const first = batch(play());
  const third = batch(play({ situation: { down: 3, distance: 12 } }));
  const cd1 = first.cd / first.thrown;
  const cd3 = third.cd / third.thrown;
  assert.ok(of(third.targets, 'Z') >= 35, `the dig is thrown on 3rd & 12 (${of(third.targets, 'Z')} of ${N})`);
  assert.ok(of(third.complete, 'Z') / of(third.targets, 'Z') >= 0.4, `and completed (${of(third.complete, 'Z')} of ${of(third.targets, 'Z')})`);
  assert.ok(of(third.targets, 'Z') > of(first.targets, 'Z') + 25, `down and distance changes who is thrown to (Z: ${of(first.targets, 'Z')} on 1st & 10, ${of(third.targets, 'Z')} on 3rd & 12)`);
  assert.ok(cd3 <= 0.45, `check-down share on 3rd & 12: ${(100 * cd3).toFixed(0)}%`);
  assert.ok(cd3 < cd1, `fewer check-downs on 3rd & 12 than on 1st & 10 (${(100 * cd3).toFixed(0)}% against ${(100 * cd1).toFixed(0)}%)`);
  assert.ok(third.firstDowns >= 30, `first downs on 3rd & 12: ${third.firstDowns} of ${N}`);
  assert.ok(third.sacks <= 10, `reading the primary through its break does not get him sacked (${third.sacks} of ${N})`);
});

// Measured: 3rd & 2 the shallow cross (H) 34 of 100 targets, the dig 0, 69 first downs; 3rd & 12 H 14, the dig 62, 63.
test('phase 5 sticks: on 3rd & 2 he takes the open route that moves the chains instead of waiting on the dig', () => {
  const short = batch(play({ situation: { down: 3, distance: 2 } }));
  const long = batch(play({ situation: { down: 3, distance: 12 } }));
  assert.ok(of(short.targets, 'H') > of(long.targets, 'H') + 10, `shallow cross: ${of(short.targets, 'H')} on 3rd & 2, ${of(long.targets, 'H')} on 3rd & 12`);
  assert.ok(of(short.targets, 'Z') < of(long.targets, 'Z'), 'the dig is the 3rd & long throw');
  assert.ok(short.firstDowns > long.firstDowns, `3rd & 2 converts more often (${short.firstDowns} against ${long.firstDowns})`);
});

// ---- defect 1: the dig, with a plan that waits for it ---------------------------------------------------------------
// Measured on these seeds: aggressiveness 0.8 against Cover 3, Z 18 targets (15 complete), 5 sacks; default plan 0;
// against Tampa 2 with the same plan 0 (two safeties: the hold does not apply and the shallow cross is thrown).
test('phase 5 hold: an aggressive plan reads the dig through its break behind a single-high shell, not behind two safeties', () => {
  const aggr = batch(play({ qb: { aggressiveness: 0.8 } }));
  const base = batch(play());
  const tampa = batch(play({ coverage: 'tampa2', qb: { aggressiveness: 0.8 } }));
  assert.ok(of(aggr.targets, 'Z') >= 6, `aggressive plan, Cover 3: dig thrown ${of(aggr.targets, 'Z')} of ${N}`);
  assert.ok(of(aggr.targets, 'Z') > of(base.targets, 'Z'), 'the plan slider changes the read');
  assert.ok(of(tampa.targets, 'Z') <= 3, `Tampa 2: dig thrown ${of(tampa.targets, 'Z')} of ${N}`);
  assert.ok(aggr.sacks <= 15, `sacks with the aggressive plan: ${aggr.sacks} of ${N} (clock-aware progression + outlet throw; 25 of 100 without them)`);
});

// ---- the evaluation: a dig is not a vertical route, and a window is confirmed before the arm starts -----------------
// Measured (3rd & 12 against Cover 3): 68 commits to Z, 0 of them back-shoulder, 6 pulled back down.
test('phase 5 evaluation: no back-shoulder throw to a dig, and few commits are pulled back down', () => {
  const third = batch(play({ situation: { down: 3, distance: 12 } }));
  assert.ok(of(third.commits, 'Z') >= 35, `commits to the dig: ${of(third.commits, 'Z')}`);
  assert.equal(of(third.backShoulder, 'Z'), 0, 'a receiver out of a dig break is not thrown a back-shoulder ball');
  assert.ok(of(third.pulls, 'Z') <= 0.35 * of(third.commits, 'Z'), `pull-downs ${of(third.pulls, 'Z')} of ${of(third.commits, 'Z')} commits (was 72 of 124 with single-look commits and stepped leverage risk)`);
});

// ---- defect 3: a seam with no break gets its look as it clears the underneath defender ---------------------------------
// Measured: Four Verticals against Cover 2, seam (Y) 57 of 100 targets, 37 complete, 5 interceptions; before
// phase 5: 0 of 199. (Against Cover 3 the single-high safety sits on it and he still checks down: not fixed.)
test('phase 5 verticals: the seam is thrown between two deep safeties', () => {
  const c2 = batch(play({ concept: 'four_verticals', formation: 'gun_2x2', coverage: 'cover2' }));
  const seam = c2.runs[0].world.players.filter((p) => p.team === 'O' && p.route && p.route.name === 'seam').map((p) => p.id);
  const tg = seam.reduce((a, id) => a + of(c2.targets, id), 0);
  const done = seam.reduce((a, id) => a + of(c2.complete, id), 0);
  assert.ok(seam.length >= 1, 'Four Verticals has a seam');
  assert.ok(tg >= 30, `seam targets against Cover 2: ${tg} of ${N}`);
  assert.ok(done / tg >= 0.5, `seam completions: ${done} of ${tg}`);
  assert.ok(c2.ints <= 12, `interceptions: ${c2.ints} of ${N}`);
});

// ---- hygiene found on the way ---------------------------------------------------------------------------------------
test('phase 5: no -0 in the decision log (a recording survives a JSON round trip) on money-down plays', () => {
  for (const coverage of ['cover3', 'cover1', 'tampa2', 'cover0_blitz']) {
    for (let s = SEED0; s < SEED0 + 6; s++) {
      const rec = runPlay(play({ coverage, situation: { down: 3, distance: 12 } }), { seed: s }).recording;
      assert.deepEqual(JSON.parse(JSON.stringify(rec)), rec, `${coverage}#${s}`);
    }
  }
});

test('phase 5: every coverage and both money downs run to a result (stale read after a pulled-down outlet throw)', () => {
  const covs = ['cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover3_buzz', 'cover3_sky', 'cover4_drop', 'quarters_match', 'cover6', 'cover0_blitz', 'zone_blitz'];
  for (const coverage of covs) {
    for (const down of [3, 4]) {
      for (let s = SEED0; s < SEED0 + 4; s++) {
        const r = runPlayLight(play({ coverage, situation: { down, distance: 12 }, qb: { aggressiveness: 0.8 } }), s).result;
        assert.ok(r && typeof r.outcome === 'string', `${coverage} ${down}&12 #${s}`);
      }
    }
  }
});
