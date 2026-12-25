// The search core of src/analysis/optimizer.js on a stand-in engine (fast, and every effect is known in advance).
import test from 'node:test';
import assert from 'node:assert/strict';
import { playSeed } from '../../src/analysis/montecarlo.js';
import {
  seedPlan, createSearch, advanceSearch, takeSearchTasks, submitSearchTask, cancelSearch, searchFinished, searchProgress, searchResult,
  compareEntry, pairedRows, entryRows, verdictOf, overfitSentence, estimateSearchPlays, signedText, BLOCK_SIZE,
} from '../../src/analysis/optimizer.js';
import { fakeRow, fakeCandidates, fakeBaseline, essence } from './helpers.js';

const yards = (row) => row.yards;
const spec = (over) => ({ baseline: fakeBaseline(), candidates: fakeCandidates(12), score: yards, seedBase: 7, rungs: [4, 8, 16], keep: 1 / 3, heldOut: 30, topK: 2, runRow: fakeRow, ...(over || {}) });
const runAll = (job) => { while (!searchFinished(job)) advanceSearch(job, 50); return searchResult(job); };

test('seedPlan: blocks follow the rungs, every seed is distinct, held-out seeds are disjoint from training', () => {
  const plan = seedPlan(12345, { rungs: [6, 12, 60], heldOut: 70 });
  assert.equal(plan.train.length, 60);
  assert.equal(plan.heldOut.length, 70);
  assert.equal(new Set(plan.train.concat(plan.heldOut)).size, 130, 'no seed is used twice');
  const train = new Set(plan.train);
  for (const s of plan.heldOut) assert.ok(!train.has(s), 'a held-out seed is not a training seed');
  assert.deepEqual(plan.rungBlocks.map((list) => list.reduce((n, b) => n + plan.blocks[b].n, 0)), [6, 6, 48]);
  for (const b of plan.blocks) assert.ok(b.n >= 1 && b.n <= BLOCK_SIZE);
  // a block's seeds are what a batch worker derives from (seedBase, index)
  const first = plan.blocks[0];
  assert.deepEqual(plan.train.slice(0, first.n), Array.from({ length: first.n }, (_, i) => playSeed(first.seedBase, i)));
  assert.deepEqual(seedPlan(12345, { rungs: [6, 12, 60], heldOut: 70 }), plan, 'deterministic');
  assert.notDeepEqual(seedPlan(12346, { rungs: [6, 12, 60], heldOut: 70 }).train, plan.train, 'another seed base gives other seeds');
  assert.equal(seedPlan(1, { rungs: [5], heldOut: 0 }).heldOut.length, 0);
});

test('the engine is asked for training seeds while choosing and for held-out seeds only in the re-test', () => {
  const byPhase = { train: new Set(), held: new Set() };
  let job = null;
  job = createSearch(spec({ runRow: (play, seed, i) => { byPhase[job.phase].add(seed); return fakeRow(play, seed, i); } }));
  const res = runAll(job);
  assert.deepEqual([...byPhase.train].sort(), res.seeds.train.slice().sort());
  assert.deepEqual([...byPhase.held].sort(), res.seeds.heldOut.slice().sort());
  for (const s of byPhase.held) assert.ok(!byPhase.train.has(s));
});

test('successive halving: everybody gets the first rung, the best third more, the finalists everything; top K are re-tested', () => {
  const res = runAll(createSearch(spec()));
  assert.equal(res.status, 'done');
  const n = res.ranked.map((r) => r.train.n).sort((a, b) => b - a);
  assert.deepEqual(n, [16, 16, 8, 8, 4, 4, 4, 4, 4, 4, 4, 4], '12 -> 4 -> 2 (never fewer than top K)');
  assert.deepEqual(res.ranked.map((r) => r.finalist), [true, true].concat(new Array(10).fill(false)));
  assert.deepEqual(res.ranked.map((r) => !!r.heldOut), [true, true].concat(new Array(10).fill(false)));
  assert.equal(res.ranked[0].heldOut.n, 30);
  assert.ok(res.ranked[0].train.diff >= res.ranked[1].train.diff, 'finalists are in training order');
  assert.deepEqual(res.ranked.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  // plays: baseline 16 + 30, candidates 12*4 + 4*4 + 2*8, re-test 2*30
  assert.equal(res.plays, 46 + 48 + 16 + 16 + 60);
  assert.equal(res.plays, estimateSearchPlays({ candidates: 12, scenarios: 1, rungs: [4, 8, 16], keep: 1 / 3, heldOut: 30, topK: 2 }));
  assert.deepEqual(res.stages.map((s) => `${s.phase}${s.rung}:${s.entries}`), ['train0:12', 'train1:4', 'train2:2', 'held-1:2']);
});

test('same inputs give the same ranking, however the work is sliced', () => {
  const whole = runAll(createSearch(spec()));
  assert.equal(essence(runAll(createSearch(spec()))), essence(whole));
  const one = createSearch(spec());
  let guard = 0;
  while (!searchFinished(one)) {
    assert.equal(advanceSearch(one, 1), 1);
    assert.ok(++guard < 5000);
  }
  assert.equal(essence(searchResult(one)), essence(whole));
  assert.notEqual(essence(runAll(createSearch(spec({ seedBase: 8 })))), essence(whole), 'another seed base is another experiment');
});

test('blocks leased to outside runners give the same result as running them here, in any completion order', () => {
  const whole = runAll(createSearch(spec()));
  const job = createSearch(spec());
  let guard = 0;
  while (!searchFinished(job)) {
    const tasks = takeSearchTasks(job, 5);
    if (tasks.length === 0) { advanceSearch(job, 3); continue; }
    assert.deepEqual(takeSearchTasks(job, 0), []);
    for (const t of tasks.reverse()) {
      const rows = [];
      for (let i = 0; i < t.n; i++) rows.push(fakeRow(t.play, playSeed(t.seedBase, i), i));
      submitSearchTask(job, t.taskId, rows);
    }
    advanceSearch(job, 2); // the two paths may be mixed freely
    assert.ok(++guard < 5000);
  }
  assert.equal(essence(searchResult(job)), essence(whole));
});

test('a leased block must come back as the completed plays of exactly its seeds', () => {
  const job = createSearch(spec());
  const [t] = takeSearchTasks(job, 1);
  const good = [];
  for (let i = 0; i < t.n; i++) good.push(fakeRow(t.play, playSeed(t.seedBase, i), i));
  assert.throws(() => submitSearchTask(job, t.taskId, good.map((r) => ({ ...r, seed: r.seed + 1 }))), /seed index/);
  assert.throws(() => submitSearchTask(job, t.taskId, good.concat(good)), /do not fit/);
  assert.throws(() => submitSearchTask(job, t.taskId, [{ seed: good[0].seed }]), /completed play/);
  const before = searchProgress(job).done;
  assert.equal(submitSearchTask(job, t.taskId, good.slice(0, 1)), false, 'a prefix puts the rest of the block back');
  assert.equal(searchProgress(job).done, before + 1);
  assert.equal(submitSearchTask(job, t.taskId, good), false, 'the lease is over: a late answer is ignored');
  assert.equal(searchProgress(job).done, before + 1);
  assert.equal(submitSearchTask(job, 999999, good), false);
  assert.equal(essence((() => { while (!searchFinished(job)) advanceSearch(job, 50); return searchResult(job); })()), essence(runAll(createSearch(spec()))));
});

test('a planted better candidate wins training AND holds up on held-out seeds', () => {
  const bonus = new Array(12).fill(0);
  bonus[7] = 6;
  const res = runAll(createSearch(spec({ candidates: fakeCandidates(12, bonus), heldOut: 60 })));
  const top = res.ranked[0];
  assert.equal(top.id, 'c7');
  assert.ok(top.train.diff > 3 && top.heldOut.diff > 3);
  assert.ok(top.heldOut.lo > 0);
  assert.equal(verdictOf(top.train, top.heldOut), 'real');
  assert.ok(Math.abs(top.heldOut.diff - 6) < top.heldOut.ci + 1e-9, 'the true effect is inside the held-out interval');
});

test('overfitting is visible: with NO real differences the training winner looks good and the held-out re-test says it is noise', () => {
  const res = runAll(createSearch(spec({ candidates: fakeCandidates(40), rungs: [4, 8], heldOut: 200, topK: 3, seedBase: 11 })));
  const tested = res.ranked.filter((r) => r.heldOut);
  assert.equal(tested.length, 3);
  for (const r of tested) {
    assert.ok(r.train.diff > 1, `${r.id}: picked because it looked ${r.train.diff.toFixed(2)} yd better on 8 training seeds`);
    assert.ok(Math.abs(r.heldOut.diff) < r.train.diff, `${r.id}: the held-out difference is smaller than the training one`);
    assert.notEqual(verdictOf(r.train, r.heldOut), 'real', `${r.id}: not reported as a real improvement`);
  }
  const s = overfitSentence(tested[0].train, tested[0].heldOut, { unit: 'yd/play', digits: 1 });
  assert.match(s, /^\+\d+\.\d yd\/play on training \(8 seeds\), [+-]?\d+\.\d \+\/- \d+\.\d on held-out \(200 seeds\): (not a real improvement|did not hold up)/);
});

test('cancel returns partial results: exactly the plays that finished, nothing validated', () => {
  let count = 0;
  const job = createSearch(spec());
  advanceSearch(job, 1000, () => ++count > 37);
  assert.ok(searchFinished(job));
  const res = searchResult(job);
  assert.equal(res.status, 'cancelled');
  assert.equal(res.cancelled, true);
  assert.equal(res.complete, false);
  assert.equal(res.plays, 37);
  assert.equal(searchProgress(job).done, 37);
  assert.equal(searchProgress(job).total, 37);
  assert.equal(res.ranked.length, 12);
  let rows = entryRows(job, '__baseline__', 0).length;
  for (const r of res.ranked) rows += entryRows(job, r.id, 0).length;
  assert.equal(rows, 37, 'every statistic is counted from the rows that exist');
  assert.ok(res.ranked.some((r) => r.train.n > 0) && res.ranked.some((r) => r.train.n === 0));
  assert.ok(res.ranked.every((r) => r.heldOut === null));
  for (const r of res.ranked) assert.equal(verdictOf(r.train, r.heldOut) === 'real', false);
  assert.equal(advanceSearch(job, 100), 0, 'a cancelled search runs nothing more');
  assert.deepEqual(takeSearchTasks(job, 5), []);
  const late = createSearch(spec());
  runAll(late);
  cancelSearch(late);
  assert.equal(searchResult(late).status, 'done', 'cancelling a finished search changes nothing');
});

test('expansion rounds: new candidates are built from the ranked finalists and compete on the same seeds', () => {
  const bonus = new Array(8).fill(0);
  bonus[2] = 9;
  bonus[5] = 7;
  const seenRounds = [];
  const res = runAll(createSearch(spec({
    candidates: fakeCandidates(8, bonus), rounds: 2, expandMax: 1,
    expand: (finalists, round) => {
      seenRounds.push([round, finalists.map((f) => f.id)]);
      if (round > 1) return [];
      assert.deepEqual(finalists.slice(0, 2).map((f) => f.id), ['c2', 'c5']);
      assert.ok(finalists[0].train.diff >= finalists[1].train.diff);
      return [{ id: 'c2+c5', plays: [{ key: 'combo', bonus: 16 }] }, { id: 'c2', plays: [{ key: 'dup' }] }];
    },
  })));
  assert.deepEqual(seenRounds.map((x) => x[0]), [1, 2]);
  assert.equal(res.ranked[0].id, 'c2+c5');
  assert.equal(res.ranked[0].round, 1);
  assert.equal(res.ranked[0].train.n, 16);
  assert.equal(res.ranked.length, 9, 'an id that already exists is not added twice');
  assert.equal(verdictOf(res.ranked[0].train, res.ranked[0].heldOut), 'real');
});

test('a weighted mix of scenarios scores every seed as the weighted average over the scenarios', () => {
  const job = createSearch({
    baseline: { plays: [{ key: 'b0' }, { key: 'b1' }] },
    candidates: [{ id: 'x', plays: [{ key: 'x0', bonus: 10 }, { key: 'x1', bonus: -2 }] }, { id: 'lazy', build: () => [{ key: 'l0' }, { key: 'l1' }] }],
    weights: [3, 1], score: yards, seedBase: 3, rungs: [20], heldOut: 10, topK: 1, runRow: fakeRow,
  });
  while (!searchFinished(job)) advanceSearch(job, 100);
  const c = compareEntry(job, job.byId.x, 'train');
  assert.equal(c.n, 20);
  const a = pairedRows(job, 'x', 0, 'train');
  const b = pairedRows(job, 'x', 1, 'train');
  let sum = 0;
  for (let i = 0; i < 20; i++) sum += 0.75 * (a.entry[i].yards - a.baseline[i].yards) + 0.25 * (b.entry[i].yards - b.baseline[i].yards);
  assert.ok(Math.abs(c.diff - sum / 20) < 1e-9);
  assert.equal(a.entry[0].seed, a.baseline[0].seed, 'paired seeds');
  assert.equal(a.entry[0].seed, b.entry[0].seed, 'the same seeds in every scenario');
  assert.equal(searchResult(job).ranked.find((r) => r.id === 'lazy').train.n, 20, 'plays from build() are made on first use');
  assert.throws(() => createSearch({ baseline: { plays: [{}] }, candidates: [{ id: 'bad', plays: [{}, {}] }], score: yards }), /one play per scenario/);
  assert.throws(() => createSearch({ baseline: { plays: [] }, score: yards }), /baseline/);
});

test('a search with no candidates still measures the baseline and finishes', () => {
  const res = runAll(createSearch(spec({ candidates: [] })));
  assert.equal(res.status, 'done');
  assert.equal(res.ranked.length, 0);
  assert.equal(res.baseline.train.n, 16);
  assert.equal(res.baseline.heldOut.n, 30);
});

test('progress: done never exceeds the estimate and the estimate ends exactly at the plays run', () => {
  const job = createSearch(spec({ rounds: 1, expandMax: 6, expand: () => [{ id: 'e1', plays: [{ key: 'e1' }] }] }));
  let last = 0;
  while (!searchFinished(job)) {
    advanceSearch(job, 7);
    const p = searchProgress(job);
    assert.ok(p.done >= last && p.done <= p.total);
    last = p.done;
  }
  const p = searchProgress(job);
  assert.equal(p.done, p.total);
  assert.equal(p.phase, 'done');
});

test('verdicts and their sentence', () => {
  const t = { n: 24, diff: 1.9, ci: 1.2, lo: 0.7, hi: 3.1 };
  assert.equal(verdictOf(t, { n: 100, diff: 1.5, ci: 0.9, lo: 0.6, hi: 2.4 }), 'real');
  assert.equal(verdictOf(t, { n: 100, diff: 0.4, ci: 0.6, lo: -0.2, hi: 1 }), 'unclear');
  assert.equal(verdictOf(t, { n: 100, diff: -0.3, ci: 0.6, lo: -0.9, hi: 0.3 }), 'worse');
  assert.equal(verdictOf(t, null), 'untested');
  assert.equal(verdictOf({ n: 8, diff: -1, ci: 1, lo: -2, hi: 0 }, null), 'no_gain');
  assert.equal(verdictOf({ n: 0, diff: 0 }, null), 'untested');
  assert.equal(overfitSentence(t, { n: 100, diff: 0.4, ci: 0.6, lo: -0.2, hi: 1 }, { unit: 'yd/play', digits: 1 }),
    '+1.9 yd/play on training (24 seeds), +0.4 +/- 0.6 on held-out (100 seeds): not a real improvement (within the noise on held-out seeds).');
  assert.equal(overfitSentence(t, null, { unit: 'yd/play' }), '+1.9 yd/play on training (24 seeds): not re-tested on held-out seeds.');
  assert.match(overfitSentence(t, { n: 100, diff: 1.5, ci: 0.9, lo: 0.6, hi: 2.4 }, { unit: 'yd/play', sign: -1 }), /^-1\.9 yd\/play on training \(24 seeds\), -1\.5 \+\/- 0\.9 on held-out/);
  assert.equal(signedText(0.04, 1), '0.0');
  assert.equal(signedText(-2, 0), '-2');
});
