// Phase 5 - pass rush / blitz / Mesh repair. Tests for the four mechanisms that were kept (notes/phase5-rush.md,
// DECISIONS.md "Phase 5 - rush"). Every outcome threshold sits between the value measured with the mechanism switched
// off and the value measured with it on, on the same seeds (both in the comments; seeds from 1000), so the tests pin
// the mechanism and its direction, not the last decimal.

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { runPlayLight, createWorld } from '../../src/sim/engine.js';
import { protectionAssignments } from '../../src/sim/linePlay.js';
import { getConcept } from '../../src/offense/concepts.js';
import { RUB_TIMING, RUB_CARRY_DIST, RUB_CARRY_SPEED, RUB_CARRY_COS, HOT_NEEDS_EYES, HOT_EYES_SPEED } from '../../src/sim/qbBrain.js';
import { LANE_NEEDS_EYES, LANE_AWAY_SPEED, LANE_AWAY_COS } from '../../src/sim/qbEval.js';

const SEED0 = 1000;
const PLAYS = [
  ['gun_trips_r', 'dagger'], ['gun_2x2', 'mesh'], ['gun_2x2', 'four_verticals'], ['gun_trips_r', 'stick'],
  ['gun_2x2', 'smash'], ['gun_trips_r', 'flood'], ['gun_trips_r', 'y_cross'], ['gun_trips_r', 'levels'],
  ['gun_2x2', 'shallow_cross'], ['gun_trips_r', 'spacing'], ['gun_2x2', 'mills'], ['gun_trips_r', 'drive'],
];
const MESH = [['gun_2x2', 'mesh']];

function batch(specs, coverages, n) {
  const o = { n: 0, yards: 0, sacks: 0, ints: 0, pressured: 0, hot: 0, targets: {}, ttt: [] };
  for (const [f, c] of specs) {
    for (const cov of coverages) {
      const p = buildPlay({ formationId: f, conceptId: c, defense: { coverageId: cov } });
      for (let s = SEED0; s < SEED0 + n; s++) {
        const run = runPlayLight(clonePlay(p), s);
        const r = run.result;
        o.n++;
        o.yards += r.yards || 0;
        if (r.outcome === 'sack') o.sacks++;
        if (r.outcome === 'interception') o.ints++;
        if (r.pressured) o.pressured++;
        let how = null;
        for (const e of run.events) if (e.type === 'throw_commit') how = e.data.how;
        if (how === 'hot') o.hot++;
        if (r.targetId) o.targets[r.targetId] = (o.targets[r.targetId] || 0) + 1;
        if (r.timeToThrow !== null && r.timeToThrow !== undefined && r.outcome !== 'sack') o.ttt.push(r.timeToThrow);
      }
    }
  }
  o.ypp = o.yards / o.n;
  o.ttt.sort((a, b) => a - b);
  o.medianTtt = o.ttt[o.ttt.length >> 1];
  return o;
}

test('constants: the mechanisms are on, with the documented values', () => {
  assert.equal(RUB_TIMING, true);
  assert.equal(RUB_CARRY_DIST, 6);
  assert.equal(RUB_CARRY_SPEED, 3);
  assert.equal(RUB_CARRY_COS, 0.6);
  assert.equal(HOT_NEEDS_EYES, true);
  assert.equal(HOT_EYES_SPEED, 3);
  assert.equal(LANE_NEEDS_EYES, true);
  assert.equal(LANE_AWAY_SPEED, 4);
  assert.equal(LANE_AWAY_COS, -0.17);
});

test('protection count: against Cover 0 the walked-up Mike is somebody\'s declared man, not a safety 7 yd deep', () => {
  // Before: the uncovered guard (or the back) declared the box defender with the smallest LATERAL offset - the spy or
  // safety at 7 yd - and the Mike at 2.5 yd came free on 85-100% of snaps.
  for (const [f, c] of [['gun_2x2', 'mesh'], ['gun_trips_r', 'dagger'], ['gun_2x2', 'shallow_cross'], ['gun_trips_r', 'flood']]) {
    for (let seed = SEED0; seed < SEED0 + 5; seed++) {
      const w = createWorld(buildPlay({ formationId: f, conceptId: c, defense: { coverageId: 'cover0' } }), { seed, record: false });
      const list = protectionAssignments(w).filter((a) => a.inProtection);
      const mine = list.filter((a) => a.manId === 'MIKE');
      assert.equal(mine.length, 1, `${c} seed ${seed}: MIKE is declared by exactly one blocker (${list.map((a) => `${a.blockerId}->${a.manId || '-'}`).join(' ')})`);
      for (const a of list) {
        if (!a.manId) continue;
        const d = w.players[w.byId[a.manId]];
        assert.ok(d.x - w.losX < 6, `${c} seed ${seed}: ${a.blockerId} declares ${a.manId}, ${(d.x - w.losX).toFixed(1)} yd off the ball`);
      }
    }
  }
});

test('protection count: Cover 0 (five rushers against five or six blockers) no longer pressures on nearly half the snaps', () => {
  // 12 plays x 30 seeds = 360 snaps: pressured 167 with the lateral-only count, 107 with the depth-aware one.
  const a = batch(PLAYS, ['cover0'], 30);
  assert.ok(a.pressured < 137, `pressured on ${a.pressured} of ${a.n}`);
});

test('Mesh is built as a rub: the two crossers name each other in the progression', () => {
  const prog = getConcept('mesh').progression;
  const over = prog.find((r) => r.tag === 'over');
  const under = prog.find((r) => r.tag === 'under');
  assert.equal(over.rubWith, 'under');
  assert.equal(under.rubWith, 'over');
  const play = buildPlay({ formationId: 'gun_2x2', conceptId: 'mesh', defense: { coverageId: 'cover1' } });
  const ids = new Set(play.offense.players.map((p) => p.id));
  const entries = play.offense.qb.progression.filter((e) => e.rubWith);
  assert.equal(entries.length, 2);
  for (const e of entries) {
    assert.ok(ids.has(e.rubWith) && e.rubWith !== e.targetId);
    assert.ok(entries.some((x) => x.targetId === e.rubWith), 'the partner is the other crosser');
  }
  // the key survives the play normaliser (a saved play keeps its timing)
  const again = clonePlay(play);
  assert.deepEqual(again.offense.qb.progression.filter((e) => e.rubWith), entries);
});

test('rub timing + lane eyes: Mesh against man coverage is thrown off the mesh and beats it', () => {
  // gun 2x2 Mesh x 100 seeds per coverage.
  //                                   rub off | rub on        lanes off | lanes on (rub on)
  // Cover 1 + Robber + 2 Man  yd/play   4.42  | 10.66
  //                           INT         28  |  0  of 300
  //                           median TTT 1.75 | 2.33 s
  // + Cover 0 (400 snaps)     sacks                              48     | 28
  //                           targets to H (the drag)            17     | 62
  const man3 = batch(MESH, ['cover1', 'cover1_robber', 'cover2_man'], 100);
  assert.ok(man3.ypp > 7.5, `Mesh v man: ${man3.ypp.toFixed(2)} yd/play`);
  assert.ok(man3.ints < 14, `Mesh v man: ${man3.ints} interceptions in ${man3.n}`);
  assert.ok(man3.medianTtt > 2.0, `Mesh v man: median release ${man3.medianTtt} s (the crossers pass at about 1.9 s)`);
  const c0 = batch(MESH, ['cover0'], 100);
  const sacks = man3.sacks + c0.sacks;
  const toH = (man3.targets.H || 0) + (c0.targets.H || 0);
  assert.ok(sacks < 38, `Mesh v the four man coverages: ${sacks} sacks in 400`);
  assert.ok(toH > 40, `Mesh v the four man coverages: the drag is the target ${toH} times in 400`);
});

test('rub timing: against zone nobody runs with the crosser and the throw is not held for the mesh', () => {
  // gun 2x2 Mesh x 60 seeds v Cover 2, Cover 3, Quarters Match, Tampa 2: median release 1.75 s off, 1.77 s on;
  // 6.92 -> 7.61 yd/play; no sacks either way.
  const z = batch(MESH, ['cover2', 'cover3', 'quarters_match', 'tampa2'], 60);
  assert.ok(z.medianTtt < 1.95, `median release ${z.medianTtt} s`);
  assert.ok(z.ypp > 6.6, `${z.ypp.toFixed(2)} yd/play`);
  assert.equal(z.sacks, 0);
});

test('hot throws need a receiver who can see them: fewer unannounced hot throws against the two blitzes', () => {
  // 12 plays x Cover 0 blitz + zone blitz x 40 seeds = 960 snaps: 640 hot throws with any eligible allowed, 578 with
  // the rule; yards per play 7.43 -> 6.95. (On the calibration seeds, 2,400 paired blitz snaps: sacks +0.42 +/- 0.13
  // points, interceptions -0.83 +/- 0.26 points.)
  const b = batch(PLAYS, ['cover0_blitz', 'zone_blitz'], 40);
  assert.ok(b.hot < 609, `${b.hot} hot throws in ${b.n}`);
  assert.ok(b.hot > 400, `the designated answers are still thrown (${b.hot})`);
  assert.ok(b.ypp < 7.19, `${b.ypp.toFixed(2)} yd/play against the blitzes`);
});
