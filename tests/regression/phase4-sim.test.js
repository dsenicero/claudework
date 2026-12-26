// Phase 4 (simulation realism repair) regression tests: one per mechanism that was added or repaired.
// Run: node --test "tests/regression/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlayLight, createWorld, step } from '../../src/sim/engine.js';
import { buildPlay, defaultPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { evaluateTarget, MISREAD_WINDOW_YD, WAIT_CARRY_TAU } from '../../src/sim/qbEval.js';
import {
  SCRAMBLE_MAX_DEPTH, SCRAMBLE_MAX_SEC, BLIND_SIDE_SEE_ANGLE, BLIND_SIDE_FIELD_ANGLE, RUSH_SEE_ANGLE, RELEASE_BAIL_MIN,
  PUMP_LATEST_SKILL, PUMP_RISK_SKILL,
} from '../../src/sim/qbBrain.js';
import { RUSH_LEAD_MAX_SEC, RUSH_LEAD_POCKET_SEC } from '../../src/sim/linePlay.js';
import { BAT_POP_FULL_SPEED } from '../../src/sim/catch.js';
import { DT, OFFENSE_COUNT } from '../../src/core/constants.js';
import { withRating, OL_IDS, seedList } from '../integrity/helpers.js';

const CONCEPTS = ['dagger', 'mesh', 'four_verticals', 'stick', 'levels', 'mills'];
const COVERS = ['cover1', 'cover3', 'tampa2', 'quarters', 'cover0_blitz', 'zone_blitz'];
const MATRIX = [];
for (const conceptId of CONCEPTS) {
  for (const coverageId of COVERS) {
    let play = null;
    try { play = buildPlay({ conceptId, defense: { coverageId } }); } catch (e) { play = null; }
    if (!play) continue;
    for (let s = 0; s < 6; s++) MATRIX.push(runPlayLight(play, 41000 + s * 17 + MATRIX.length));
  }
}

// ---- (g) scrambles: a race against the defenders he perceives, bounded in depth and in time -------------------------
test('P4 scramble: the quarterback never retreats without end and no play runs into the time limit', () => {
  assert.ok(MATRIX.length >= 150, `matrix ${MATRIX.length}`);
  let scrambles = 0;
  for (const run of MATRIX) {
    assert.notEqual(run.result.outcome, 'timeout');
    const start = run.events.find((e) => e.type === 'scramble' || e.type === 'scramble_start');
    if (!start) continue;
    scrambles++;
    const end = run.events[run.events.length - 1];
    // SCRAMBLE_MAX_SEC behind the line, then the ball is out or he is going forward: the whole play stays short
    assert.ok(end.t - start.t <= SCRAMBLE_MAX_SEC + 6, `a scramble lasted ${(end.t - start.t).toFixed(1)} s`);
    if (run.result.outcome === 'sack') assert.ok(run.result.yards > -(SCRAMBLE_MAX_DEPTH + 12), `sacked ${run.result.yards} yd deep`);
  }
  assert.ok(scrambles >= 3, `scrambles do happen (${scrambles} in ${MATRIX.length} plays)`);
});

// ---- (c) the free blind-side rusher gets home; the same rusher off the front shoulder is seen and answered ----------
function freeEdge(free) {
  let p = clonePlay(defaultPlay());
  const man = (id, targetId) => { const q = p.offense.players.find((x) => x.id === id); q.role = 'block'; q.block = { rule: 'man', targetId }; };
  man('LT', free === 'RE' ? 'DT1' : 'RE'); man('LG', 'DT1'); man('C', 'DT1'); man('RG', 'DT2'); man('RT', free === 'LE' ? 'DT2' : 'LE');
  p.offense.protection.scheme = 'man';
  const rb = p.offense.players.find((x) => x.id === 'RB'); rb.role = 'route'; rb.block = null; rb.route.releaseDelay = 0;
  p = withRating(p, OL_IDS, ['pbk', 'str', 'anc', 'awr', 'agi', 'ftw'], 90);
  p = withRating(p, ['LE', 'DT1', 'DT2', 'RE'], ['pmv', 'fmv', 'str', 'bsh', 'spd', 'acc'], 75);
  return p;
}
test('P4 blind side: an unblocked end behind a right-handed quarterback sacks him far more often than one in front of him', () => {
  assert.ok(BLIND_SIDE_SEE_ANGLE < RUSH_SEE_ANGLE && BLIND_SIDE_FIELD_ANGLE > 0);
  const tally = (free) => {
    let sacks = 0; let yards = 0;
    const seeds = seedList(60, 6900);
    for (const seed of seeds) {
      const r = runPlayLight(freeEdge(free), seed).result;
      if (r.outcome === 'sack') sacks++;
      if (r.outcome === 'complete' || r.outcome === 'sack' || r.outcome === 'scramble') yards += r.yards;
    }
    return { sacks, ypp: yards / seeds.length, n: seeds.length };
  };
  const blind = tally('RE'); // the defence's right end comes from the offence's left: his back
  const front = tally('LE');
  assert.ok(blind.sacks >= 0.15 * blind.n, `blind-side free rusher: ${blind.sacks}/${blind.n} sacks`);
  assert.ok(blind.sacks >= front.sacks + 0.1 * blind.n, `blind ${blind.sacks} vs front ${front.sacks}`);
  assert.ok(blind.ypp < front.ypp - 3, `yards per play ${blind.ypp.toFixed(1)} (blind) vs ${front.ypp.toFixed(1)} (front)`);
});

test('P4 free rusher: his lead on the quarterback is bounded (no telepathic cut-off of a man standing in the pocket)', () => {
  assert.ok(RUSH_LEAD_POCKET_SEC > 0 && RUSH_LEAD_POCKET_SEC < RUSH_LEAD_MAX_SEC && RUSH_LEAD_MAX_SEC <= 1.5);
});

// ---- (a) the quarterback's picture of a window depends on how well he reads coverage --------------------------------
function worldAt(play, seed, sec) {
  const w = createWorld(play, { seed });
  let guard = 0;
  while (w.phase !== 'dead' && (w.snapTick < 0 || (w.tick - w.snapTick) * DT < sec) && guard++ < 2000) step(w);
  return w;
}
test('P4 misread: a poor reader of coverage misjudges the window he is looking at; a perfect one does not', () => {
  assert.ok(MISREAD_WINDOW_YD > 0);
  const errs = { hi: 0, lo: 0 };
  let n = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const w = worldAt(buildPlay({ conceptId: 'stick', defense: { coverageId: 'cover3' } }), seed, 1.3);
    if (w.phase === 'dead' || w.ball.state !== 'held') continue;
    const q = w.players[w.qb.idx];
    const keep = q.d.optionReadSkill;
    for (let i = 0; i < OFFENSE_COUNT; i++) {
      const p = w.players[i];
      if (!p.route || i === w.qb.idx) continue;
      const out = {};
      q.d.optionReadSkill = 1;
      evaluateTarget(w, i, out);
      const truth = out.projSep;
      if (!(truth > 0.5)) continue; // (clamped at 0: nothing to compare)
      q.d.optionReadSkill = 0.95;
      evaluateTarget(w, i, out);
      const hi = Math.abs(out.projSep - truth);
      q.d.optionReadSkill = 0.4;
      evaluateTarget(w, i, out);
      const lo = Math.abs(out.projSep - truth);
      errs.hi += hi; errs.lo += lo; n++;
    }
    q.d.optionReadSkill = keep;
  }
  assert.ok(n >= 40, `comparisons ${n}`);
  assert.ok(errs.hi / n < 0.12, `a 95-skill reader is off by ${(errs.hi / n).toFixed(2)} yd on average`);
  assert.ok(errs.lo / n > 0.5 && errs.lo > 5 * errs.hi, `a 40-skill reader is off by ${(errs.lo / n).toFixed(2)} yd (vs ${(errs.hi / n).toFixed(2)})`);
});

test('P4 misread: the evaluation stays deterministic and side-effect free (same world, same answer; no rng draw)', () => {
  const w = worldAt(defaultPlay(), 77, 1.4);
  if (w.phase === 'dead') return;
  const a = {}; const b = {};
  const s0 = JSON.stringify(w.rng);
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    if (!w.players[i].route) continue;
    evaluateTarget(w, i, a);
    evaluateTarget(w, i, b);
    assert.equal(a.projSep, b.projSep);
    assert.equal(a.intRisk, b.intRisk);
    assert.equal(a.compProb, b.compProb);
  }
  assert.equal(JSON.stringify(w.rng), s0, 'evaluateTarget draws nothing from world.rng');
});

// ---- (d) a route that has not broken yet is judged as the on-time throw, not as a throw at the stem ------------------
test('P4 pre-break routes: the evaluation waits for the break (out.wait > 0 before it, 0 after it)', () => {
  assert.ok(WAIT_CARRY_TAU > 0);
  let before = 0; let after = 0;
  for (let seed = 1; seed <= 12; seed++) {
    for (const sec of [0.9, 3.2]) {
      const w = worldAt(defaultPlay(), seed, sec);
      if (w.phase === 'dead' || w.ball.state !== 'held') continue;
      const z = w.players.findIndex((p) => p.id === 'Z'); // the 15-yd dig: breaks about 2.3 s after the snap
      const out = {};
      evaluateTarget(w, z, out);
      if (sec < 1) { assert.ok(out.preBreak, 'on his stem at 0.9 s'); assert.ok(out.wait > 0, `wait ${out.wait}`); before++; }
      else { assert.ok(!out.preBreak); assert.equal(out.wait, 0); after++; }
    }
  }
  assert.ok(before >= 8 && after >= 3, `${before} before, ${after} after`);
});

// ---- (a) the ball he no longer believes in is wasted, not delivered ---------------------------------------------------
test('P4 release: a throw whose picture has gone bad by the release is thrown away - and a throwaway is never intercepted as a pass', () => {
  assert.ok(RELEASE_BAIL_MIN >= 0.25 && PUMP_LATEST_SKILL > 0 && PUMP_RISK_SKILL > 0);
  let wasted = 0;
  for (const run of MATRIX) {
    const w = run.events.find((e) => e.type === 'window_closed' && /will not deliver/.test(e.text));
    if (!w) continue;
    wasted++;
    assert.ok(w.data.intRisk > RELEASE_BAIL_MIN, `he wasted a throw he put at ${w.data.intRisk}`);
    assert.ok(run.events.some((e) => e.type === 'throwaway'), 'the ball is thrown away');
    assert.notEqual(run.result.outcome, 'complete');
    assert.equal(run.result.targetId, null);
  }
  assert.ok(wasted >= 1, `seen ${wasted} in ${MATRIX.length} plays`);
});

// ---- ball: a deflected ball loses its pace --------------------------------------------------------------------------
test('P4 deflections: a batted ball is not kept in the air for seconds', () => {
  assert.ok(BAT_POP_FULL_SPEED > 5);
  let seen = 0;
  for (const run of MATRIX) {
    const first = run.events.find((e) => e.type === 'tip' || e.type === 'pbu');
    if (!first || run.result.outcome === 'complete' || run.result.outcome === 'interception') continue;
    const end = run.events.find((e) => e.type === 'incomplete');
    if (!end) continue;
    seen++;
    assert.ok(end.t - first.t <= 2.4, `a deflected ball stayed up ${(end.t - first.t).toFixed(2)} s`);
  }
  assert.ok(seen >= 10, `deflections seen ${seen}`);
});

// ---- result bookkeeping ------------------------------------------------------------------------------------------------
test('P4 result: the reported gain never contradicts the first-down flag', () => {
  let n = 0;
  for (const run of MATRIX) {
    const r = run.result;
    if (r.outcome !== 'complete' && r.outcome !== 'scramble') continue;
    n++;
    const toGo = Math.round((run.world.firstDownX - run.world.losX) * 100) / 100;
    assert.equal(r.firstDown, r.yards >= toGo - 1e-9 || r.touchdown, `${r.yards} yd of ${toGo}: firstDown ${r.firstDown}`);
    if (r.outcome === 'complete') assert.ok(Math.abs(r.airYards + r.yac - r.yards) < 0.021);
  }
  assert.ok(n >= 60);
});

// ---- sack attempts are logged draws --------------------------------------------------------------------------------------
test('P4 sack attempts: a quarterback slipping a sack is logged as a missed tackle flagged data.sack, with the draw', () => {
  let n = 0;
  for (const run of MATRIX) {
    for (const e of run.events) {
      if (!(e.type === 'sack' || (e.type === 'missed_tackle' && e.data && e.data.sack))) continue;
      n++;
      assert.ok(e.data.prob >= 0.2 - 1e-3 && e.data.prob <= 0.98 + 1e-3);
      if (Math.abs(e.data.roll - e.data.prob) > 1e-2) assert.equal(e.type === 'sack', e.data.roll < e.data.prob);
    }
  }
  assert.ok(n >= 8, `sack attempts ${n}`);
});
