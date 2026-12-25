// src/analysis/counterplay.js: the defensive side of the search.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlay, clonePlay } from '../../src/offense/playbuilder.js';
import { COVERAGES, applyDefense } from '../../src/defense/coverages.js';
import { searchFinished, advanceSearch } from '../../src/analysis/optimizer.js';
import {
  CALL_KINDS, listCallOps, applyCall, buildCall, defenseSignature, createCounterplay, counterplayResult, explainCall, runCounterplaySync,
  runCounterplay, estimateCounterplay,
} from '../../src/analysis/counterplay.js';
import { demoPlay, deepFreeze, fakeRow } from './helpers.js';

const row = (i, over) => ({ i, seed: i, coverageId: null, outcome: 'incomplete', yards: 0, airYards: 0, yac: 0, targetId: null, receiverId: null, interceptedById: null, timeToThrow: 2.5, timeToPressure: null, pressured: false, sacked: false, qbHit: false, scrambled: false, touchdown: false, firstDown: false, turnover: false, endX: 0, endY: 0, catchX: null, catchY: null, ticks: 1, duration: 1, ...over });

test('every single defensive change is a valid play with the same offense and a different defense', () => {
  const play = deepFreeze(demoPlay());
  const ops = listCallOps(play, { fronts: true, techniques: true, disguises: true });
  assert.equal(ops.filter((o) => o.kind === 'coverage').length, COVERAGES.length - 1, 'every other coverage');
  for (const kind of CALL_KINDS) assert.ok(ops.some((o) => o.kind === kind.id), `has a ${kind.id} change`);
  assert.equal(listCallOps(play, {}).length, COVERAGES.length - 1, 'coverages only by default');
  const sigs = new Set([defenseSignature(play)]);
  for (const op of ops) {
    const call = buildCall(play, [op]);
    assert.ok(call, op.text);
    assert.deepEqual(validatePlay(call.play), [], op.text);
    assert.deepEqual(call.play.offense, play.offense, `${op.text}: the offense is untouched`);
    assert.deepEqual(call.play.situation, play.situation);
    assert.deepEqual(applyDefense(clonePlay(call.play)).defense, call.play.defense, `${op.text}: aligned`);
    for (const k of Object.keys(op.patch)) assert.deepEqual(call.play.defense[k], op.patch[k], `${op.text}: ${k} is set`);
    assert.deepEqual(applyCall(play, call.patch), call.play, 'the patch the UI applies gives the same play');
    assert.ok(typeof call.label === 'string' && call.label.length > 3);
    sigs.add(defenseSignature(call.play));
  }
  assert.ok(sigs.size > ops.length * 0.7, 'most single changes really change the defense');
});

test('calls combine one change per slot, in a canonical order', () => {
  const play = demoPlay();
  const ops = listCallOps(play, { techniques: true });
  const cov = ops.find((o) => o.patch.coverageId === 'cover1');
  const press = ops.find((o) => o.slot === 'press');
  const cush = ops.filter((o) => o.slot === 'cushion');
  const a = buildCall(play, [press, cov]);
  assert.deepEqual(a, buildCall(play, [cov, press]));
  assert.equal(a.play.defense.coverageId, 'cover1');
  assert.equal(a.play.defense.pressLevel, press.patch.pressLevel);
  assert.match(a.label, /^Cover 1.* \+ press the corners$/);
  assert.equal(buildCall(play, [cush[0], cush[1]]), null, 'two cushions cannot both be called');
  assert.equal(buildCall(play, []), null);
  assert.match(buildCall(play, [press]).label, /Cover 3.*press the corners/, 'a technique change names the coverage it is played with');
});

test('explainCall reports what the rows show: the route taken away, the pressure, the cost', () => {
  const play = demoPlay();
  const base = [];
  const call = [];
  for (let i = 0; i < 40; i++) {
    // current call: H catches 3 of every 4 for 12 yd; this call: H is thrown at once in ten, RB gets the ball, more pressure
    base.push(i % 4 < 3 ? row(i, { outcome: 'complete', yards: 12, targetId: 'H', receiverId: 'H' }) : row(i, { targetId: 'H' }));
    if (i % 10 === 0) call.push(row(i, { outcome: 'complete', yards: 12, targetId: 'H', receiverId: 'H' }));
    else if (i % 10 < 5) call.push(row(i, { outcome: 'complete', yards: 4, targetId: 'RB', receiverId: 'RB', pressured: true }));
    else if (i % 10 < 7) call.push(row(i, { outcome: 'sack', yards: -7, sacked: true, pressured: true }));
    else call.push(row(i, { targetId: 'RB', pressured: true }));
  }
  const why = explainCall(play, call, base);
  assert.equal(why.n, 40);
  assert.equal(why.measures.takenAway, 'H');
  assert.equal(why.measures.opened, 'RB');
  assert.match(why.reasons[0], /^Takes away H's shallow cross: against the current call he caught 75\.0 balls per 100 dropbacks for 9\.0 yd per dropback; against this one 10\.0 for 1\.2 yd \(thrown at on 100% of dropbacks before, 10% now\)\.$/);
  assert.ok(why.reasons.some((r) => /^More pressure: the quarterback is pressured on 90% of dropbacks \(current call 0%\) and sacked on 20% \(current call 0%\)\.$/.test(r)), why.reasons.join(' | '));
  assert.ok(why.reasons.some((r) => /^The cost: RB's .* gets more - 1\.6 yd per dropback, up from 0\.0\.$/.test(r)), why.reasons.join(' | '));
  assert.equal(why.reasons[why.reasons.length - 1], 'Measured on 40 simulated dropbacks of each call on identical seeds.');
  const h = why.measures.receivers.find((r) => r.id === 'H');
  assert.deepEqual([h.base.targets, h.base.completions, h.call.targets, h.call.completions], [40, 30, 4, 4]);
  // nothing differs -> it says so instead of inventing a reason
  const same = explainCall(play, base, base);
  assert.equal(same.measures.takenAway, null);
  assert.match(same.reasons[0], /^No single route and no change in the rush stands out/);
  assert.deepEqual(explainCall(play, [], []).reasons, ['Not simulated yet.']);
});

test('the search: the defense wants the offense low; a planted strong coverage is recommended, a weak one is not', () => {
  const play = demoPlay();
  const bonus = { cover1: -5, tampa2: 4 }; // yards the OFFENSE gains or loses against that coverage
  const runRow = (p, seed, i) => fakeRow({ key: p.defense.coverageId, bonus: bonus[p.defense.coverageId] || 0 }, seed, i);
  const res = runCounterplaySync(play, { budget: { id: 't', label: 't', rungs: [8, 24], keep: 1 / 3, heldOut: 80, topK: 3, depth: 1, beam: 1, partners: 1 }, seedBase: 5, runRow });
  assert.equal(res.status, 'done');
  assert.equal(res.kind, 'counterplay');
  assert.equal(res.ranked.length, COVERAGES.length - 1);
  assert.equal(res.ranked[0].id, 'coverage=cover1');
  assert.deepEqual(res.ranked[0].patch, { coverageId: 'cover1' });
  assert.ok(res.ranked[0].train.diff < -3 && res.ranked[0].heldOut.hi < 0, 'reported from the offense\'s side: negative = good for the defense');
  assert.equal(res.ranked[0].verdict, 'real');
  assert.equal(res.answers[0], 'coverage=cover1');
  assert.ok(res.answers.indexOf('coverage=tampa2') < 0);
  assert.match(res.headline, /^Best defensive answer: Cover 1.*\. Offense Yds\/play: -\d+\.\d yd\/play on training \(24 seeds\), -\d+\.\d \+\/- \d+\.\d on held-out \(80 seeds\): holds up/);
  assert.equal(res.current.coverageId, 'cover3');
  assert.ok(res.baseline.train.value > 0 && res.baseline.heldOut.n === 80);
  assert.equal(new Set(res.seeds.trainSeeds.concat(res.seeds.heldOutSeeds)).size, 104);
  assert.ok(Array.isArray(res.ranked[0].reasons) && res.ranked[0].reasons.length >= 1);
  assert.match(res.caveat, /simulat/i);
  const tampa = res.ranked.find((r) => r.id === 'coverage=tampa2');
  assert.ok(tampa.train.diff > 0 && tampa.verdict !== 'real');
  assert.equal(JSON.stringify(runCounterplaySync(play, { budget: res.budget, seedBase: 5, runRow }).ranked.map((r) => [r.id, r.train, r.heldOut])), JSON.stringify(res.ranked.map((r) => [r.id, r.train, r.heldOut])), 'deterministic');
});

test('technique and front changes are combined with the best coverages in a second round', () => {
  const play = demoPlay();
  const yardsOf = (p) => (p.defense.coverageId === 'cover1' ? -3 : 0) + (p.defense.pressLevel > 0.5 ? -3 : 0);
  const runRow = (p, seed, i) => fakeRow({ key: `${p.defense.coverageId}|${p.defense.pressLevel}|${p.defense.cushion}|${p.defense.cornerLeverage}|${p.defense.safetyDepth}`, bonus: yardsOf(p) }, seed, i);
  const opts = { budget: { id: 't', label: 't', rungs: [10, 30], keep: 1 / 3, heldOut: 80, topK: 3, depth: 2, beam: 2, partners: 2 }, techniques: true, seedBase: 8, runRow };
  const res = runCounterplaySync(play, opts);
  assert.equal(res.answers[0], 'coverage=cover1 | press=0.6', res.ranked.slice(0, 4).map((r) => r.id).join(', '));
  const best = res.ranked.find((r) => r.id === res.answers[0]);
  assert.deepEqual(best.patch, { coverageId: 'cover1', pressLevel: 0.6 });
  assert.equal(best.round, 1);
  assert.ok(res.plays <= estimateCounterplay(play, opts).plays, 'the estimate is an upper bound');
  assert.equal(estimateCounterplay(play, opts).calls, listCallOps(play, { techniques: true }).length);
});

test('cancel returns partial results; the real engine runs every coverage (small run)', async () => {
  const play = demoPlay();
  let n = 0;
  const cancelled = await runCounterplay(play, { budget: 'quick', chunkPlays: 3, yieldFn: () => Promise.resolve(), shouldCancel: () => ++n > 9 });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.plays, 9);
  assert.deepEqual(cancelled.answers, []);
  assert.match(cancelled.headline, /^Cancelled after 9 simulations\./);
  const res = runCounterplaySync(play, { budget: { id: 't', label: 't', rungs: [3], keep: 1, heldOut: 3, topK: 1, depth: 1, beam: 1, partners: 1 }, seedBase: 77 });
  assert.equal(res.status, 'done');
  assert.ok(res.ranked.every((r) => r.train.n === 3), 'every coverage was simulated on the training seeds');
  assert.equal(res.plays, 3 + 3 + (COVERAGES.length - 1) * 3 + 3);
  for (const r of res.ranked) assert.ok(r.reasons.length >= 1 && r.reasons.every((t) => typeof t === 'string' && t.length > 10));
});

test('custom defender assignments stay in place under every call, and the result says so', () => {
  const play = demoPlay();
  play.defense.overrides = { WILL: { type: 'rush' } }; // the user sent the Will linebacker
  applyDefense(play);
  assert.deepEqual(validatePlay(play), []);
  assert.equal(play.defense.players.find((p) => p.id === 'WILL').assignment.type, 'rush');
  const job = createCounterplay(play, { budget: { id: 't', label: 't', rungs: [2], keep: 1, heldOut: 0, topK: 1, depth: 1, beam: 1, partners: 1 }, runRow: (p, seed, i) => fakeRow({ key: p.defense.coverageId }, seed, i) });
  assert.ok(Object.keys(job.calls).length >= 5);
  for (const id of Object.keys(job.calls)) {
    assert.deepEqual(job.calls[id].play.defense.overrides, play.defense.overrides);
    assert.equal(job.calls[id].play.defense.players.find((p) => p.id === 'WILL').assignment.type, 'rush', `${id}: the Will still rushes`);
  }
  while (!searchFinished(job.search)) advanceSearch(job.search, 50);
  assert.equal(counterplayResult(job).overridesKept, 1);
});
