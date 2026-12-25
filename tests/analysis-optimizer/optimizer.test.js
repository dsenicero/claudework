// The optimizer on the REAL engine: a planted, obviously better variation is found and holds up on held-out seeds;
// the same inputs give the same ranking; cancel returns what finished. (About 500 simulated plays in total.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlay, clonePlay } from '../../src/offense/playbuilder.js';
import { applyDefense } from '../../src/defense/coverages.js';
import { runPlayLight } from '../../src/sim/engine.js';
import { resultRow, playSeed } from '../../src/analysis/montecarlo.js';
import {
  createOptimizer, advanceOptimizer, optimizerResult, runOptimizerSync, runOptimizer, generateVariations, takeSearchTasks, submitSearchTask,
  searchFinished, advanceSearch, OBJECTIVES, getObjective, isSuccess, pointsLike, BUDGETS, BUDGET_IDS, getBudget, ESTIMATE_CAVEAT, plausibilityWarning, IMPLAUSIBLE,
} from '../../src/analysis/optimizer.js';
import { clearPlayerRoute } from '../../src/ui/features/offense/edits.js';
import { demoPlay, fakeRow } from './helpers.js';

const SMALL = { id: 'test', label: 'Test', rungs: [6, 12], keep: 1 / 3, heldOut: 30, topK: 2, depth: 1, beam: 1, partners: 1, depthDeltas: [2], splitDeltas: [2] };
const rank = (res) => JSON.stringify(res.ranked.map((r) => [r.id, r.train, r.heldOut, r.verdict, r.sentence]));

/** The demo play with every route cleared: all five eligibles stay in to block and there is nobody to throw to. */
function crippled() {
  const play = demoPlay();
  for (const id of ['X', 'Z', 'H', 'Y', 'RB']) clearPlayerRoute(play, id);
  applyDefense(play);
  return play;
}

test('a planted obviously better variation (the routes put back) is ranked first and validated on held-out seeds', () => {
  const base = crippled();
  assert.deepEqual(validatePlay(base), []);
  const full = demoPlay();
  const planted = { id: 'planted', ops: [], kind: 'route', label: 'Give the five eligibles their routes back', changes: ['Give the five eligibles their routes back'], play: full };
  const others = generateVariations(base, { kinds: ['protection', 'split'] });
  assert.ok(others.length >= 4);
  const variations = others.slice(0, 3).concat([planted], others.slice(3));
  const res = runOptimizerSync(base, { objective: 'yards', budget: SMALL, variations, seedBase: 20260 });
  assert.equal(res.status, 'done');
  assert.equal(res.complete, true);
  const top = res.ranked[0];
  assert.equal(top.id, 'planted', `ranking: ${res.ranked.map((r) => `${r.id} ${r.train.diff.toFixed(1)}`).join(', ')}`);
  assert.equal(top.train.n, 12);
  assert.ok(top.train.diff > 1, `training gain ${top.train.diff}`);
  assert.equal(top.heldOut.n, 30);
  assert.ok(top.heldOut.lo > 0, `held-out gain ${top.heldOut.diff} +/- ${top.heldOut.ci}`);
  assert.equal(top.verdict, 'real');
  assert.equal(res.recommended, 'planted');
  assert.match(res.headline, /^Best change that held up: Give the five eligibles their routes back\. \+\d+\.\d yd\/play on training \(12 seeds\), \+\d+\.\d \+\/- \d+\.\d on held-out \(30 seeds\): holds up/);
  assert.equal(res.caveat, ESTIMATE_CAVEAT);
  assert.match(res.caveat, /simulat/i);
  // the reported numbers are counts of the plays: re-simulate the held-out seeds and compare
  let sum = 0;
  for (const seed of res.seeds.heldOutSeeds) sum += resultRow(runPlayLight(full, seed).result, 0, seed, null).yards - resultRow(runPlayLight(base, seed).result, 0, seed, null).yards;
  assert.ok(Math.abs(sum / 30 - top.heldOut.diff) < 1e-9, 'held-out difference = mean paired difference of the two plays on the held-out seeds');
  assert.equal(new Set(res.seeds.trainSeeds.concat(res.seeds.heldOutSeeds)).size, 42, 'training and held-out seeds are disjoint');
  assert.equal(top.stats.n, 42);
  assert.ok(top.stats.variant.yardsPerPlay > top.stats.baseline.yardsPerPlay);
});

test('same inputs give the same ranking: synchronous, sliced, and leased-out runs agree', async () => {
  const play = demoPlay();
  const opts = { objective: 'points', budget: { ...SMALL, rungs: [3, 6], heldOut: 8, depth: 2, beam: 2, partners: 3 }, kinds: ['protection', 'concept'], seedBase: 99 };
  const a = runOptimizerSync(play, opts);
  assert.ok(a.ranked.length >= 15);
  assert.equal(a.status, 'done');
  // sliced
  const job = createOptimizer(play, opts);
  while (advanceOptimizer(job, 7) > 0) { /* keep going */ }
  assert.equal(rank(optimizerResult(job)), rank(a));
  // leased out in blocks to "workers" that derive seeds the way the batch worker does
  const leased = createOptimizer(play, opts);
  while (!searchFinished(leased.search)) {
    const tasks = takeSearchTasks(leased.search, 3);
    if (tasks.length === 0) { advanceSearch(leased.search, 1); continue; }
    for (const t of tasks) {
      const rows = [];
      for (let i = 0; i < t.n; i++) { const seed = playSeed(t.seedBase, i); rows.push(JSON.parse(JSON.stringify(resultRow(runPlayLight(t.play, seed).result, i, seed, null)))); }
      submitSearchTask(leased.search, t.taskId, rows);
    }
  }
  assert.equal(rank(optimizerResult(leased)), rank(a));
  // asynchronous chunked run
  const viaAsync = await runOptimizer(play, { ...opts, chunkPlays: 9, yieldFn: () => Promise.resolve() });
  assert.equal(rank(viaAsync), rank(a));
  // any combination the second round tried (whether there is one depends on what the engine made of these seeds) is a real play
  for (const c of a.ranked.filter((r) => r.kind === 'combo')) {
    assert.deepEqual(validatePlay(c.play), []);
    assert.equal(c.changes.length, 2);
  }
});

test('beam search: two single changes that each help are combined, and the combination is ranked above both', () => {
  // A stand-in engine (so the test does not hang on what the real one makes of a seed): max protection is worth
  // +4 yards, the Levels concept +6, together +10. Everything else is worth nothing.
  const play = demoPlay();
  const bonus = (p) => (p.offense.protection.scheme === 'max' ? 4 : 0) + (p.offense.conceptId === 'levels' ? 6 : 0);
  const opts = { budget: { ...SMALL, rungs: [8, 16], heldOut: 30, topK: 3, depth: 2, beam: 2, partners: 3 }, kinds: ['protection', 'concept'], seedBase: 3,
    runRow: (p, seed, i) => fakeRow({ key: `${p.offense.conceptId}/${p.offense.protection.scheme}`, bonus: bonus(p) }, seed, i) };
  assert.notEqual(play.offense.protection.scheme, 'max');
  assert.notEqual(play.offense.conceptId, 'levels');
  const res = runOptimizerSync(play, opts);
  const combos = res.ranked.filter((r) => r.kind === 'combo');
  assert.ok(combos.length > 0, 'the second round combined finalists');
  for (const c of combos) {
    assert.deepEqual(validatePlay(c.play), []);
    assert.equal(c.changes.length, 2);
    assert.equal(c.round, 1);
  }
  const top = res.ranked[0];
  assert.equal(top.id, 'concept:levels + protection:max', `ranking: ${res.ranked.slice(0, 4).map((r) => r.id).join(', ')}`);
  assert.equal(top.play.offense.conceptId, 'levels');
  assert.equal(top.play.offense.protection.scheme, 'max');
  assert.equal(top.verdict, 'real');
  assert.equal(res.recommended, top.id);
  assert.ok(top.heldOut.diff > res.ranked.find((r) => r.id === 'concept:levels').train.diff - 3);
  assert.equal(rank(runOptimizerSync(play, opts)), rank(res), 'and the same again');
});

test('cancel returns partial results from the real engine', async () => {
  const play = demoPlay();
  let calls = 0;
  const res = await runOptimizer(play, { budget: SMALL, kinds: ['protection'], seedBase: 5, chunkPlays: 4, yieldFn: () => Promise.resolve(), shouldCancel: () => ++calls > 20 });
  assert.equal(res.status, 'cancelled');
  assert.equal(res.complete, false);
  assert.equal(res.plays, 20);
  assert.ok(res.baseline.train.n > 0 && res.baseline.train.n < 12);
  assert.ok(res.ranked.some((r) => r.train.n > 0));
  assert.equal(res.recommended, null);
  assert.ok(res.ranked.every((r) => r.heldOut === null && r.verdict !== 'real'));
  assert.match(res.headline, /^Cancelled after 20 simulations\. Stopped before the held-out re-test/);
});

test('a weighted coverage mix: every variation is simulated against each coverage on the same seeds', () => {
  const play = demoPlay();
  const seen = {};
  const res = runOptimizerSync(play, {
    budget: { ...SMALL, rungs: [4], heldOut: 6, topK: 1 }, kinds: ['protection'], coverages: [{ id: 'cover1', weight: 3 }, { id: 'tampa2', weight: 1 }], seedBase: 4,
    runRow: (p, seed, i) => { (seen[p.defense.coverageId] = seen[p.defense.coverageId] || new Set()).add(seed); return fakeRow({ key: `${p.defense.coverageId}|${p.offense.protection.scheme}` }, seed, i); },
  });
  assert.deepEqual(Object.keys(seen).sort(), ['cover1', 'tampa2']);
  assert.deepEqual([...seen.cover1].sort(), [...seen.tampa2].sort());
  assert.deepEqual(res.coverages.map((c) => [c.id, c.weight]), [['cover1', 0.75], ['tampa2', 0.25]]);
  assert.equal(res.plays, 2 * (4 + 6 + 5 * 4 + 6));
  assert.equal(res.ranked[0].stats.n, 10, 'side statistics use every paired seed the finalist played (4 training + 6 held-out)');
});

test('an invalid play is refused with the reason', () => {
  const broken = clonePlay(demoPlay());
  broken.offense.players.pop();
  assert.throws(() => createOptimizer(broken, {}), /cannot be simulated/);
});

test('objectives score single completed plays; budgets grow', () => {
  assert.deepEqual(OBJECTIVES.map((o) => o.id), ['yards', 'completion', 'explosive', 'safe', 'success', 'points']);
  const sit = { down: 1, distance: 10 };
  const row = (over) => ({ outcome: 'complete', yards: 0, sacked: false, turnover: false, touchdown: false, firstDown: false, ...over });
  assert.equal(getObjective('yards').score(row({ yards: 12 }), sit), 12);
  assert.equal(getObjective('completion').score(row({}), sit), 100);
  assert.equal(getObjective('completion').score(row({ outcome: 'incomplete' }), sit), 0);
  assert.equal(getObjective('explosive').score(row({ yards: 20 }), sit), 100);
  assert.equal(getObjective('explosive').score(row({ yards: 19 }), sit), 0);
  assert.equal(getObjective('safe').score(row({ outcome: 'interception', turnover: true }), sit), 0);
  assert.equal(getObjective('safe').score(row({ outcome: 'sack', sacked: true }), sit), 0);
  assert.equal(getObjective('safe').score(row({ outcome: 'incomplete' }), sit), 100);
  assert.equal(isSuccess(row({ yards: 4 }), { down: 1, distance: 10 }), true, '40% of the distance on first down');
  assert.equal(isSuccess(row({ yards: 3.9 }), { down: 1, distance: 10 }), false);
  assert.equal(isSuccess(row({ yards: 5 }), { down: 2, distance: 10 }), false, '60% on second down');
  assert.equal(isSuccess(row({ yards: 6 }), { down: 2, distance: 10 }), true);
  assert.equal(isSuccess(row({ yards: 9 }), { down: 3, distance: 10 }), false, 'all of it on third down');
  assert.equal(isSuccess(row({ yards: 2, touchdown: true }), { down: 3, distance: 10 }), true);
  assert.equal(isSuccess(row({ yards: 30, turnover: true }), sit), false);
  assert.ok(pointsLike(row({ yards: 12, firstDown: true }), sit) > pointsLike(row({ yards: 9 }), sit));
  assert.ok(pointsLike(row({ outcome: 'interception', turnover: true }), sit) < -3);
  assert.ok(pointsLike(row({ yards: 5, firstDown: true }), { down: 3, distance: 4 }) > pointsLike(row({ yards: 5, firstDown: true }), { down: 1, distance: 4 }), 'a conversion is worth more on a late down');
  assert.equal(getObjective('nonsense').id, 'yards');
  assert.deepEqual(BUDGET_IDS, ['quick', 'standard', 'deep']);
  for (let i = 1; i < BUDGET_IDS.length; i++) {
    const a = BUDGETS[BUDGET_IDS[i - 1]];
    const b = BUDGETS[BUDGET_IDS[i]];
    assert.ok(b.rungs[b.rungs.length - 1] > a.rungs[a.rungs.length - 1] && b.heldOut > a.heldOut && b.topK >= a.topK);
  }
  assert.equal(getBudget('nope').id, 'standard');
  assert.equal(getBudget(SMALL).heldOut, 30);
});

test('production no real pass play sustains is labelled as a likely weakness of the simulated defense, not hidden or re-ranked', () => {
  const stats = (n, ypp, expl) => ({ n, variant: { yardsPerPlay: ypp, explosivePct: expl }, baseline: { yardsPerPlay: 6, explosivePct: 8 } });
  assert.equal(plausibilityWarning(stats(56, 7.4, 12)), null);
  assert.equal(plausibilityWarning(stats(IMPLAUSIBLE.minPlays - 1, 30, 70)), null, 'too few plays to say anything');
  assert.match(plausibilityWarning(stats(56, 25.6, 63)), /Too good to be true: 25\.6 yards per play with 63% explosive plays over 56 simulated dropbacks/);
  assert.match(plausibilityWarning(stats(56, 9, 45)), /weakness of the simulated defense/);
  assert.equal(plausibilityWarning(null), null);
  // in a result: the fake engine gives one candidate 30 extra yards on every play
  const play = demoPlay();
  const vars = generateVariations(play, { kinds: ['protection'] }).slice(0, 3);
  const res = runOptimizerSync(play, { budget: SMALL, variations: vars, runRow: (p, seed, i) => fakeRow({ key: p.offense.protection.scheme, bonus: p.offense.protection.scheme === vars[1].play.offense.protection.scheme ? 30 : 0 }, seed, i) });
  assert.equal(res.ranked[0].id, vars[1].id, 'the ranking is untouched');
  assert.equal(res.recommended, vars[1].id);
  assert.match(res.ranked[0].warning, /Too good to be true/);
  assert.match(res.headline, /Too good to be true/);
  assert.equal(res.ranked.filter((r) => r.warning).length, 1);
});
