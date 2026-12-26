// Phase 5 - zone coverage repair. One test per mechanism that was kept (notes/phase5-zone.md, DECISIONS.md "Phase 5 -
// zone coverage"). Every comparison runs the same seeds on both sides; the thresholds sit between the value measured
// before the repair and the value measured after it (both given in the comments, 120 seeds from 1000), so they pin
// the mechanism and not the last decimal.

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlay, clonePlay, DEFAULT_PLAY_SPEC } from '../../src/offense/playbuilder.js';
import { runPlayLight, runPlay } from '../../src/sim/engine.js';
import { setMotion } from '../../src/ui/features/offense/edits.js';
import { SOLO_WEAK_APEX_ZONE } from '../../src/defense/coverages.js';
import {
  RALLY_TO_MAN, RALLY_MAN_LATE_SEC, RALLY_MAN_MAX_SEC, RALLY_MAN_NEAR_YD, RALLY_MAN_MIN_SPEED,
  FLAT_TRIGGER_MAX_SEC, FLAT_TRIGGER_SKILL0, flatTriggerSec,
} from '../../src/sim/coverageBrain.js';

const SEED0 = 1000;
const N = 120;
const COVER = ['CB1', 'CB2', 'NB', 'FS', 'SS', 'MIKE', 'WILL'];

function play(o = {}) {
  const d = DEFAULT_PLAY_SPEC;
  const p = buildPlay({
    formationId: o.formation || d.formationId, personnel: d.personnel, conceptId: o.concept || d.conceptId,
    defense: { personnel: 'nickel', frontId: 'over', coverageId: o.coverage || 'cover3' },
  });
  // the path the editor takes: the motion is added and H's route is re-fitted to the spot he snaps from
  if (o.motion) setMotion(p, 'H', 'across');
  if (o.zcv !== undefined) for (const q of p.defense.players) if (COVER.includes(q.id)) q.attrs.zcv = o.zcv;
  return p;
}

function batch(p, n = N) {
  const out = { n, yards: 0, yac: 0, complete: 0, explosive: 0, ints: 0, sacks: 0 };
  for (let s = SEED0; s < SEED0 + n; s++) {
    const r = runPlayLight(clonePlay(p), s).result;
    out.yards += r.yards || 0;
    if (r.outcome === 'complete') {
      out.complete++;
      out.yac += r.yac || 0;
    }
    if ((r.yards || 0) >= 20) out.explosive++;
    if (r.outcome === 'interception') out.ints++;
    if (r.outcome === 'sack') out.sacks++;
  }
  out.ypp = out.yards / n;
  out.yacPerCatch = out.yac / Math.max(1, out.complete);
  return out;
}

test('constants: the three mechanisms are on, with the documented values', () => {
  assert.equal(SOLO_WEAK_APEX_ZONE, 'hook');
  assert.equal(RALLY_TO_MAN, true);
  assert.equal(RALLY_MAN_LATE_SEC, 0.3);
  assert.equal(RALLY_MAN_MAX_SEC, 1.0);
  assert.equal(RALLY_MAN_NEAR_YD, 4);
  assert.equal(RALLY_MAN_MIN_SPEED, 3);
  assert.equal(FLAT_TRIGGER_MAX_SEC, 1.3);
  assert.equal(FLAT_TRIGGER_SKILL0, 0.5);
});

test('Quarters solo check: against 3x1 the weak apex is the weak hook player; against 2x2 both apexes stay curl-flat', () => {
  const apex = (p) => p.defense.players.filter((d) => d.assignment && d.assignment.rule === 'q_apex').map((d) => d.assignment);
  const trips = apex(play({ coverage: 'quarters_match' }));
  assert.equal(trips.length, 2);
  const solo = trips.find((a) => a.call === 'solo');
  const stress = trips.find((a) => a.call === 'stress');
  assert.ok(solo && stress, 'one apex has the solo call, the other the stress call');
  assert.equal(solo.zone, `hook_${solo.side}`);
  assert.equal(stress.zone, `curl_flat_${stress.side}`);
  const balanced = apex(play({ coverage: 'quarters_match', formation: 'gun_2x2', concept: 'smash' }));
  assert.equal(balanced.length, 2);
  for (const a of balanced) {
    assert.equal(a.call, 'base');
    assert.equal(a.zone, `curl_flat_${a.side}`);
  }
});

test('Quarters Match against the demo play (3x1): the weak hook is no longer empty', () => {
  // before: 15.6 yd/play, 12.3 yd after the catch (200 seeds). after: 9.3 / 5.0 (120 seeds)
  const b = batch(play({ coverage: 'quarters_match' }));
  assert.ok(b.ypp < 12, `yards / play ${b.ypp.toFixed(2)}`);
  assert.ok(b.yacPerCatch < 8, `yards after the catch ${b.yacPerCatch.toFixed(2)}`);
});

test('H across in motion is no longer an explosive play against zone and match coverage', () => {
  // yd/play before (200 seeds) -> after (120 seeds): Cover 3 21.1 -> 11.1, Quarters Match 29.9 -> 12.2, Cover 6 24.6 -> 15.8
  const c3 = batch(play({ coverage: 'cover3', motion: true }));
  assert.ok(c3.ypp < 15, `Cover 3: ${c3.ypp.toFixed(2)} yd/play`);
  assert.ok(c3.explosive / c3.n < 0.4, `Cover 3: explosive ${c3.explosive} of ${c3.n} (before: 77%)`);
  const qm = batch(play({ coverage: 'quarters_match', motion: true }));
  assert.ok(qm.ypp < 18, `Quarters Match: ${qm.ypp.toFixed(2)} yd/play`);
  assert.ok(qm.yacPerCatch < 13, `Quarters Match: ${qm.yacPerCatch.toFixed(2)} yd after the catch (before: 26.6)`);
  const c6 = batch(play({ coverage: 'cover6', motion: true }));
  assert.ok(c6.ypp < 20, `Cover 6: ${c6.ypp.toFixed(2)} yd/play`);
});

test('the shallow cross against Cover 3: the catch is tackled, not escorted', () => {
  // yards after the catch before 9.5 (200 seeds), after 5.9 (120 seeds)
  const b = batch(play({ coverage: 'cover3', concept: 'shallow_cross', formation: 'gun_2x2' }));
  assert.ok(b.yacPerCatch < 7.7, `yards after the catch ${b.yacPerCatch.toFixed(2)}`);
});

test('flatTriggerSec: zone skill decides how early a flat defender recognises the crosser', () => {
  assert.equal(flatTriggerSec(0.3), 0);
  assert.equal(flatTriggerSec(FLAT_TRIGGER_SKILL0), 0);
  assert.equal(flatTriggerSec(1), FLAT_TRIGGER_MAX_SEC);
  assert.equal(flatTriggerSec(1.4), FLAT_TRIGGER_MAX_SEC);
  let last = -1;
  for (let zs = 0; zs <= 1.0001; zs += 0.05) {
    const t = flatTriggerSec(zs);
    assert.ok(t >= last, `not decreasing at ${zs.toFixed(2)}`);
    last = t;
  }
});

test('rating direction: Zone Coverage 40 -> 95 on the same seeds takes yards off the crosser', () => {
  // H across, yd/play at 40 -> 95 (120 seeds): Cover 3 16.5 -> 9.7, Cover 6 22.8 -> 10.4, Cover 4 22.0 -> 9.8
  for (const [coverage, min] of [['cover3', 3], ['cover6', 6], ['cover4_drop', 6]]) {
    const lo = batch(play({ coverage, motion: true, zcv: 40 }));
    const hi = batch(play({ coverage, motion: true, zcv: 95 }));
    assert.ok(lo.ypp - hi.ypp > min, `${coverage}: ${lo.ypp.toFixed(2)} at 40 -> ${hi.ypp.toFixed(2)} at 95, expected a drop of more than ${min}`);
    assert.ok(lo.yacPerCatch > hi.yacPerCatch, `${coverage}: yards after the catch ${lo.yacPerCatch.toFixed(2)} -> ${hi.yacPerCatch.toFixed(2)}`);
  }
});

test('the changed plays are deterministic and their recordings survive a JSON round trip', () => {
  for (const o of [{ coverage: 'cover3', motion: true }, { coverage: 'quarters_match' }, { coverage: 'cover6', motion: true }]) {
    const p = play(o);
    for (const seed of [1000, 1001, 1002]) {
      const a = runPlay(clonePlay(p), { seed, record: true });
      const b = runPlay(clonePlay(p), { seed, record: true });
      assert.deepEqual(a.result, b.result);
      assert.deepEqual(a.recording, b.recording);
      assert.deepEqual(JSON.parse(JSON.stringify(a.recording)), a.recording);
    }
  }
});

test('a rallying defender never reacts to the throw sooner than he could have seen it', () => {
  // every break_on_ball event of 60 plays against three coverages: after the release, never inside 0.1 s of it
  let seen = 0;
  for (const coverage of ['cover3', 'quarters_match', 'cover6']) {
    const p = play({ coverage, motion: true });
    for (let seed = SEED0; seed < SEED0 + 20; seed++) {
      const r = runPlay(clonePlay(p), { seed, record: false });
      const rel = r.events.find((e) => e.type === 'throw_release');
      for (const e of r.events) {
        if (e.type !== 'break_on_ball') continue;
        seen++;
        assert.ok(rel && e.tick >= rel.tick + 6, `${coverage} seed ${seed}: ${e.text}`);
        assert.ok(e.data.reaction >= 0.1, `${coverage} seed ${seed}: reaction ${e.data.reaction}`);
      }
    }
  }
  assert.ok(seen > 60, `break_on_ball events checked: ${seen}`);
});
