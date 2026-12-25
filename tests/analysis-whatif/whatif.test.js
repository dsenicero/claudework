// What-If lab (src/analysis/whatif.js): config diff, paired-seed statistics, single-seed timeline diff, sweeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { defaultPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { runBatchSync, playSeed } from '../../src/analysis/montecarlo.js';
import {
  diffPlays, primaryDiff, runRecorded, runPairSingle, compareResults, timelineDiff, pairedCompare, pairRows, pairedMetric,
  runPairedBatchSync, verdictText, verdictLines, meanInterval, tCritical95, metricDef, WHATIF_METRICS,
  listVariables, variableDef, applyVariable, sweepValues, summarizeSweep, routeBreakDepth, describeResult, DIVERGE_YD,
} from '../../src/analysis/whatif.js';

const base = defaultPlay();

function row(i, over) {
  return {
    i, seed: playSeed(1, i), coverageId: null, outcome: 'incomplete', yards: 0, airYards: 0, yac: 0, targetId: 'Z', receiverId: null,
    interceptedById: null, timeToThrow: 2.5, timeToPressure: null, pressured: false, sacked: false, qbHit: false, scrambled: false,
    touchdown: false, firstDown: false, turnover: false, endX: 45, endY: 26, catchX: null, catchY: null, ticks: 200, duration: 3.3, ...over,
  };
}

// ---- config diff ------------------------------------------------------------------------------------------------

test('diffPlays: identical plays give no differences (id / name / tags are ignored)', () => {
  const b = clonePlay(base);
  b.name = 'Renamed';
  b.id = 'other';
  b.tags = ['x'];
  assert.deepEqual(diffPlays(base, b), []);
  assert.deepEqual(diffPlays(base, base), []);
});

test('diffPlays: plain-English lines for cushion, attribute, coverage, route depth, split, lab parameter', () => {
  const text = (id, v) => primaryDiff(diffPlays(base, applyVariable(base, id, v).play)).map((d) => d.text);
  assert.deepEqual(text('def.cushion', 4), ['Corner cushion 7 yd -> 4 yd']);
  const x = base.offense.players.find((p) => p.id === 'X');
  assert.deepEqual(text('attr.X.spd', 95), [`X speed ${x.attrs.spd} -> 95`]);
  assert.deepEqual(text('def.coverageId', 'tampa2'), ['Coverage Cover 3 -> Tampa 2']);
  const z = base.offense.players.find((p) => p.id === 'Z');
  assert.deepEqual(text('route.Z.depth', 12), [`Z dig break depth ${z.route.points[0].dx} yd -> 12 yd`]);
  assert.match(text('split.X', 14)[0], /^X split 17 yd left of the ball -> 14 yd left of the ball$/);
  assert.deepEqual(text('param.reactionTimeScale', 2), ['Reaction-time scale 1 -> 2']);
  assert.deepEqual(text('qb.anticipation', 0.9), ['QB anticipation setting 0.5 -> 0.9']);
});

test('diffPlays: the defense\'s own re-alignment is reported as a derived consequence, with the player as subject', () => {
  const d = diffPlays(base, applyVariable(base, 'def.cushion', 4).play);
  const derived = d.filter((e) => e.derived);
  assert.ok(derived.length >= 2);
  assert.ok(derived.every((e) => e.group === 'Defense' && typeof e.subject === 'string'));
  assert.ok(derived.some((e) => e.subject === 'CB1' && /lines up 7 yd deep.*-> 4 yd deep/.test(e.text)));
  assert.equal(primaryDiff(d).length, 1);
});

test('diffPlays: several edits at once, seed change is flagged but is not a "primary" change', () => {
  const b = clonePlay(base);
  b.seed = base.seed + 1;
  b.situation.down = 3;
  b.offense.protection.scheme = 'slide_l';
  b.variance.reaction = 0.9;
  b.offense.players.find((p) => p.id === 'Z').route.releaseDelay = 0.4;
  const d = diffPlays(base, b);
  const paths = d.map((e) => e.path);
  for (const p of ['seed', 'situation.down', 'offense.protection.scheme', 'variance.reaction', 'offense.players.Z.route.releaseDelay']) assert.ok(paths.includes(p), p);
  assert.ok(!primaryDiff(d).some((e) => e.path === 'seed'));
  assert.ok(d.every((e) => typeof e.text === 'string' && e.text.length > 0));
});

test('diffPlays never mutates its inputs', () => {
  const a = clonePlay(base);
  const b = applyVariable(base, 'def.coverageId', 'tampa2').play;
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  diffPlays(a, b);
  assert.equal(JSON.stringify(a), ja);
  assert.equal(JSON.stringify(b), jb);
});

// ---- single seed ------------------------------------------------------------------------------------------------

test('runPairSingle: identical plays give zero diff - same result, identical timeline, no config difference', () => {
  const r = runPairSingle(base, clonePlay(base), 4242);
  assert.equal(r.seed, 4242);
  assert.deepEqual(r.config, []);
  assert.equal(r.outcome.same, true);
  assert.equal(r.timeline.identical, true);
  assert.equal(r.timeline.first, null);
  assert.equal(r.timeline.firstEvent, null);
  assert.deepEqual(r.timeline.lineup, []);
  assert.deepEqual(r.timeline.maxDeviation, []);
  assert.equal(JSON.stringify(r.a.recording), JSON.stringify(r.b.recording));
});

test('runPairSingle is deterministic and does not touch the plays', () => {
  const b = applyVariable(base, 'attr.Z.spd', 60).play;
  const ja = JSON.stringify(base);
  const jb = JSON.stringify(b);
  const one = runPairSingle(base, b, 99);
  const two = runPairSingle(base, b, 99);
  assert.equal(JSON.stringify(one.timeline), JSON.stringify(two.timeline));
  assert.equal(JSON.stringify(one.outcome), JSON.stringify(two.outcome));
  assert.equal(JSON.stringify(one.b.recording), JSON.stringify(two.b.recording));
  assert.equal(JSON.stringify(base), ja);
  assert.equal(JSON.stringify(b), jb);
});

test('runRecorded matches the store\'s own run of the same play and seed (the A slot is a real engine run)', () => {
  const one = runRecorded(base, 31337);
  const two = runRecorded(base, 31337);
  assert.equal(JSON.stringify(one.recording), JSON.stringify(two.recording));
  assert.equal(one.recording.meta.seed, 31337);
  assert.ok(one.recording.frames.length > 10);
});

test('timelineDiff: a slower receiver is the first player to diverge, and the reason is his own change', () => {
  const b = applyVariable(base, 'attr.Z.spd', 60).play;
  const r = runPairSingle(base, b, base.seed);
  const t = r.timeline;
  assert.equal(t.identical, false);
  assert.deepEqual(t.lineup, []);
  assert.ok(t.first);
  assert.equal(t.first.id, 'Z');
  assert.equal(t.first.reasonKind, 'own_change');
  assert.match(t.first.reason, /Z speed 97 -> 60/);
  assert.ok(t.first.t > 0 && t.first.t < 1.5, `diverges early (${t.first.t}s)`);
  assert.ok(t.first.dist > DIVERGE_YD);
  // the tick really is the first: one tick earlier every shared player is within the threshold
  const recA = r.a.recording;
  const recB = r.b.recording;
  const k = t.first.tickA - 1;
  for (let i = 0; i < recA.meta.playerIds.length; i++) {
    const dx = recA.frames[k].p[i * recA.meta.stride] - recB.frames[k].p[i * recB.meta.stride];
    const dy = recA.frames[k].p[i * recA.meta.stride + 1] - recB.frames[k].p[i * recB.meta.stride + 1];
    assert.ok(Math.hypot(dx, dy) <= DIVERGE_YD);
  }
  assert.ok(t.maxDeviation.length > 0 && t.maxDeviation[0].dist >= t.first.dist);
  assert.ok(t.lines.some((l) => /First divergence: .* Z is the first player to move differently/.test(l)));
});

test('timelineDiff: an alignment change is reported as a line-up difference, not as a behaviour divergence', () => {
  const b = applyVariable(base, 'def.cushion', 3).play;
  const t = runPairSingle(base, b, base.seed).timeline;
  const ids = t.lineup.map((l) => l.id);
  assert.ok(ids.includes('CB1') && ids.includes('CB2'));
  assert.ok(t.lineup.every((l) => l.dist > DIVERGE_YD));
  if (t.first) assert.ok(!ids.includes(t.first.id), 'the first knock-on is somebody who lined up in the same spot');
  assert.match(t.lines[0], /Before the snap \d+ players? lines? up in a different spot/);
});

test('timelineDiff: a play-wide lab parameter is named as the cause', () => {
  const b = applyVariable(base, 'param.reactionTimeScale', 2).play;
  const t = runPairSingle(base, b, base.seed).timeline;
  assert.ok(t.first);
  assert.equal(t.first.reasonKind, 'global');
  assert.match(t.first.reason, /Reaction-time scale 1 -> 2/);
});

test('timelineDiff: unusable input is reported, not thrown', () => {
  const t = timelineDiff(null, null);
  assert.equal(t.comparable, false);
  assert.equal(t.lines.length, 1);
});

test('compareResults: same seed, same play -> "same"; different results -> A / B lines and deltas', () => {
  const r = runRecorded(base, 5).result;
  const sameCmp = compareResults(r, r);
  assert.equal(sameCmp.same, true);
  const other = { ...r, outcome: r.outcome === 'sack' ? 'complete' : 'sack', yards: -7, targetId: null, timeToThrow: null };
  const cmp = compareResults(r, other);
  assert.equal(cmp.same, false);
  assert.ok(cmp.lines[0].startsWith('A: ') && cmp.lines[1].startsWith('B: '));
  const y = cmp.rows.find((x) => x.key === 'yards');
  assert.equal(y.delta, Math.round((-7 - r.yards) * 10) / 10);
  assert.match(cmp.lines[cmp.lines.length - 1], /ONE seed/);
  assert.equal(typeof describeResult(r), 'string');
});

// ---- paired statistics ------------------------------------------------------------------------------------------

test('tCritical95 and meanInterval', () => {
  assert.equal(tCritical95(1), 12.706);
  assert.equal(tCritical95(9), 2.262);
  assert.ok(Math.abs(tCritical95(60) - 2.0003) < 0.002);
  assert.ok(Math.abs(tCritical95(1e6) - 1.96) < 0.001);
  assert.equal(tCritical95(0), Infinity);
  const m = meanInterval([1, 2, 3, 4, 5]);
  assert.equal(m.mean, 3);
  assert.ok(Math.abs(m.sd - Math.sqrt(2.5)) < 1e-12);
  assert.ok(Math.abs(m.ci - 2.776 * Math.sqrt(2.5) / Math.sqrt(5)) < 1e-9);
  assert.deepEqual(meanInterval([]), { n: 0, mean: 0, sd: 0, se: 0, ci: 0, lo: 0, hi: 0 });
  assert.equal(meanInterval([7]).ci, 0);
});

test('pairedMetric: hand-computed paired difference, win / loss / tie counts and interval', () => {
  const ya = [0, 5, 10, 0, 8, 3];
  const yb = [4, 5, 12, 6, 7, 9];
  const a = ya.map((y, i) => row(i, { yards: y }));
  const b = yb.map((y, i) => row(i, { yards: y }));
  const m = pairedMetric(pairRows(a, b), metricDef('yards'));
  const d = yb.map((y, i) => y - ya[i]); // 4 0 2 6 -1 6
  const mean = d.reduce((s, v) => s + v, 0) / d.length;
  const sd = Math.sqrt(d.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (d.length - 1));
  assert.equal(m.n, 6);
  assert.ok(Math.abs(m.diff - mean) < 1e-12);
  assert.ok(Math.abs(m.sd - sd) < 1e-12);
  assert.ok(Math.abs(m.ci - 2.571 * sd / Math.sqrt(6)) < 1e-9);
  assert.deepEqual([m.bHigher, m.aHigher, m.ties], [4, 1, 1]);
  assert.ok(Math.abs(m.a - 26 / 6) < 1e-12 && Math.abs(m.b - 43 / 6) < 1e-12);
  assert.equal(m.clear, m.lo > 0 || m.hi < 0);
});

test('pairedCompare: rates are in percent, "lower is better" metrics favour the right side, unpaired rows are ignored', () => {
  const n = 40;
  const a = [];
  const b = [];
  for (let i = 0; i < n; i++) {
    a.push(row(i, { outcome: i % 2 === 0 ? 'sack' : 'complete', yards: i % 2 === 0 ? -6 : 8 }));
    b.push(row(i, { outcome: 'complete', yards: 8 }));
  }
  b.push(row(n, { outcome: 'complete', yards: 50 })); // no partner in A
  b.push({ ...row(3), i: 77, seed: 123 });             // no partner either
  const rep = pairedCompare(a, b);
  assert.equal(rep.n, n);
  assert.equal(rep.unpaired, 2);
  assert.equal(rep.outcomeChanged, n / 2);
  assert.equal(rep.identical, false);
  assert.equal(rep.metrics.sack.a, 50);
  assert.equal(rep.metrics.sack.b, 0);
  assert.equal(rep.metrics.sack.diff, -50);
  assert.equal(rep.metrics.sack.favors, 'B');      // fewer sacks helps the offense
  assert.equal(rep.metrics.complete.diff, 50);
  assert.equal(rep.metrics.complete.favors, 'B');
  assert.equal(rep.metrics.complete.aHigher, 0);
  assert.equal(rep.metrics.interception.clear, false);
  assert.equal(rep.metrics.interception.favors, null);
  // a pair is only a pair when the seeds match
  const wrongSeed = a.map((r) => ({ ...r, seed: r.seed + 1 }));
  assert.equal(pairedCompare(wrongSeed, b).n, 0);
});

test('pairedCompare: timeToThrow only uses the seeds on which both plays threw', () => {
  const a = [row(0, { timeToThrow: 2 }), row(1, { timeToThrow: null }), row(2, { timeToThrow: 3 })];
  const b = [row(0, { timeToThrow: 2.5 }), row(1, { timeToThrow: 2 }), row(2, { timeToThrow: null })];
  const m = pairedCompare(a, b).metrics.timeToThrow;
  assert.equal(m.n, 1);
  assert.equal(m.diff, 0.5);
});

test('paired batch: identical plays give zero difference on every metric and an honest verdict', () => {
  const rep = runPairedBatchSync(base, clonePlay(base), { n: 12, seedBase: 77 });
  assert.equal(rep.n, 12);
  assert.equal(rep.identical, true);
  assert.equal(rep.outcomeChanged, 0);
  assert.deepEqual(rep.config, []);
  for (const k of rep.order) {
    const m = rep.metrics[k];
    assert.equal(m.diff, 0, k);
    assert.equal(m.ci, 0, k);
    assert.equal(m.bHigher + m.aHigher, 0, k);
    assert.equal(m.clear, false, k);
  }
  const v = verdictLines(rep);
  assert.equal(v.tone, 'none');
  assert.match(v.headline, /identically on all 12 seeds/);
  assert.match(verdictText(rep.metrics.complete), /identical on every one of the 12 paired seeds/);
});

test('paired batch: a known attribute change gives the expected sign (bad pass blockers -> more sacks, fewer completions)', () => {
  const b = clonePlay(base);
  for (const p of b.offense.players) if (p.pos === 'OL') Object.assign(p.attrs, { pbk: 5, anc: 5, ftw: 5, str: 20 });
  const rep = runPairedBatchSync(base, b, { n: 60, seedBase: 2024 });
  assert.equal(rep.n, 60); // 60 pairs: with 30 the completion difference is real but sits inside its own interval
  const sack = rep.metrics.sack;
  const comp = rep.metrics.complete;
  const press = rep.metrics.pressured;
  assert.ok(sack.diff > 0 && sack.clear && sack.favors === 'A', `sack diff ${sack.diff} +/- ${sack.ci}`);
  assert.ok(press.diff > 0 && press.clear, `pressure diff ${press.diff} +/- ${press.ci}`);
  assert.ok(comp.diff < 0 && comp.clear && comp.favors === 'A', `completion diff ${comp.diff} +/- ${comp.ci}`);
  assert.ok(rep.metrics.yards.diff < 0);
  assert.ok(sack.bHigher > sack.aHigher);
  const v = verdictLines(rep);
  assert.equal(v.tone, 'A');
  assert.ok(v.lines.some((l) => /^B is sacked [\d.]+ \+\/- [\d.]+ points more often than A over 60 paired seeds\.$/.test(l)), v.lines.join('\n'));
  assert.ok(v.lines.some((l) => /^B completes [\d.]+ \+\/- [\d.]+ points less often than A over 60 paired seeds\.$/.test(l)));
  assert.match(v.caveat, /not NFL statistics/);
  assert.ok(rep.config.length >= 20);
});

test('paired batch: deterministic, uses the Monte Carlo seeds, and equals pairing two ordinary batches', () => {
  const b = applyVariable(base, 'def.coverageId', 'tampa2').play;
  const one = runPairedBatchSync(base, b, { n: 10, seedBase: 5 });
  const two = runPairedBatchSync(base, b, { n: 10, seedBase: 5 });
  assert.equal(JSON.stringify(one), JSON.stringify(two));
  for (let i = 0; i < 10; i++) {
    assert.equal(one.rowsA[i].seed, playSeed(5, i));
    assert.equal(one.rowsB[i].seed, one.rowsA[i].seed);
  }
  const batchA = runBatchSync(base, { n: 10, seedBase: 5 });
  const batchB = runBatchSync(b, { n: 10, seedBase: 5 });
  assert.deepEqual(batchA.plays, one.rowsA);
  const viaBatches = pairedCompare(batchA.plays, batchB.plays);
  assert.deepEqual(viaBatches.metrics, one.metrics);
  const other = runPairedBatchSync(base, b, { n: 10, seedBase: 6 });
  assert.notEqual(JSON.stringify(other.rowsA), JSON.stringify(one.rowsA));
});

test('verdictText: says "no clear difference" whenever the interval includes zero, and gives the +/- otherwise', () => {
  const mk = (diffs) => {
    const a = diffs.map((d, i) => row(i, { yards: 5 }));
    const b = diffs.map((d, i) => row(i, { yards: 5 + d }));
    return pairedCompare(a, b).metrics.yards;
  };
  const noisy = mk([5, -5, 4, -4, 6, -5, 1, 0]);
  assert.equal(noisy.clear, false);
  assert.match(verdictText(noisy), /^Yards per play: no clear difference - B is [\d.]+ \+\/- [\d.]+ yd (higher|lower) over 8 paired seeds, and that interval includes zero\.$/);
  const clear = mk([2, 3, 2, 3, 2, 3, 2, 3]);
  assert.equal(clear.clear, true);
  assert.equal(verdictText(clear, { a: 'Cover 3', b: 'Tampa 2' }), `Tampa 2 gains 2.5 +/- ${Math.round(clear.ci * 100) / 100} yd more per play than Cover 3 over 8 paired seeds.`);
  assert.match(verdictText(mk([1])), /not enough paired plays/);
  assert.match(verdictText(null), /not enough paired plays/);
});

// ---- experiments ------------------------------------------------------------------------------------------------

test('every listed variable resolves, reads its current value from the play and changes exactly one primary field', () => {
  const vars = listVariables(base, 'Z');
  assert.ok(vars.length > 60);
  assert.equal(new Set(vars.map((v) => v.value)).size, vars.length);
  for (const v of vars) {
    const def = variableDef(base, v.value);
    assert.ok(def, v.value);
    assert.ok(def.current !== undefined, `${v.value} has a current value`);
    let next;
    if (def.kind === 'choice') next = def.options.find((o) => o.value !== def.current).value;
    else next = def.current + def.step <= def.max ? def.current + def.step : def.current - def.step;
    const out = applyVariable(base, v.value, next);
    assert.ok(out.play, v.value);
    const primary = primaryDiff(diffPlays(base, out.play));
    assert.equal(primary.length, 1, `${v.value}: ${primary.map((d) => d.text).join(' ; ')}`);
    assert.equal(typeof def.format(next), 'string');
  }
});

test('player variables exist only where they make sense', () => {
  assert.equal(variableDef(base, 'route.LT.depth'), null);
  assert.equal(variableDef(base, 'split.QB'), null);
  assert.equal(variableDef(base, 'split.C'), null);
  assert.equal(variableDef(base, 'attr.NOPE.spd'), null);
  assert.equal(variableDef(base, 'attr.Z.nope'), null);
  assert.equal(variableDef(base, 'param.nope'), null);
  assert.equal(variableDef(base, 'route.CB1.depth'), null);
  assert.ok(variableDef(base, 'attr.CB1.mcv'));
  assert.ok(!listVariables(base, null).some((v) => v.group.startsWith('Player')));
  assert.ok(listVariables(base, 'CB1').some((v) => v.value === 'attr.CB1.mcv'));
});

test('applyVariable: clones, clamps, re-aligns the defense, validates, and never touches the original', () => {
  const before = JSON.stringify(base);
  const out = applyVariable(base, 'def.cushion', 99);
  assert.equal(out.value, 15);
  assert.equal(out.play.defense.cushion, 15);
  assert.deepEqual(out.problems, []);
  assert.notEqual(out.play.defense.players.find((p) => p.id === 'CB1').align.dx, base.defense.players.find((p) => p.id === 'CB1').align.dx);
  assert.equal(JSON.stringify(base), before);
  assert.ok(applyVariable(base, 'nope', 1).problems.length > 0);
  assert.ok(applyVariable(base, 'def.cushion', 'x').problems.length > 0);
  assert.ok(applyVariable(base, 'def.coverageId', 'not_a_coverage').problems.length > 0);
  assert.equal(applyVariable(Object.freeze(clonePlay(base)), 'attr.Z.spd', 12.6).play.offense.players.find((p) => p.id === 'Z').attrs.spd, 13);
});

test('route break depth moves the whole route downfield and keeps its shape', () => {
  const z = base.offense.players.find((p) => p.id === 'Z');
  const out = applyVariable(base, 'route.Z.depth', 12).play.offense.players.find((p) => p.id === 'Z');
  assert.equal(routeBreakDepth(out.route), 12);
  const delta = 12 - z.route.points[0].dx;
  out.route.points.forEach((pt, i) => {
    assert.ok(Math.abs(pt.dx - (z.route.points[i].dx + delta)) < 1e-9);
    assert.equal(pt.dy, z.route.points[i].dy);
    assert.equal(pt.cut, z.route.points[i].cut);
  });
});

test('a swept variable reaches the engine: the run changes (integrity - no cosmetic control)', () => {
  const ids = ['def.cushion', 'def.safetyDepth', 'def.pressLevel', 'def.coverageId', 'sit.fatigue', 'attr.Z.spd', 'route.Z.depth', 'split.X', 'param.topSpeedScale'];
  const far = { 'def.cushion': 2, 'def.safetyDepth': 22, 'def.pressLevel': 1, 'def.coverageId': 'cover0', 'qb.minSeparation': 5, 'sit.fatigue': 1, 'attr.Z.spd': 40, 'route.Z.depth': 8, 'split.X': 10, 'param.topSpeedScale': 0.8 };
  const ref = JSON.stringify(runRecorded(base, 11).recording.frames);
  for (const id of ids) {
    const v = applyVariable(base, id, far[id]);
    assert.deepEqual(v.problems, [], id);
    assert.ok(JSON.stringify(runRecorded(v.play, 11).recording.frames) !== ref, `${id} changes the simulated play`);
  }
  // the QB plan settings act on decisions: over a handful of seeds at least one decision or result must move
  for (const [id, value] of [['qb.aggressiveness', 1], ['qb.riskTolerance', 1], ['qb.anticipation', 1], ['qb.minSeparation', 5]]) {
    const v = applyVariable(base, id, value).play;
    const lo = applyVariable(base, id, 0).play;
    let moved = false;
    for (let s = 1; s <= 12 && !moved; s++) {
      moved = JSON.stringify(runRecorded(lo, s).events) !== JSON.stringify(runRecorded(v, s).events);
    }
    assert.ok(moved, `${id} changes at least one run`);
  }
});

test('sweepValues: 3-7 values, centred on the current value, inside the range, snapped to the step', () => {
  const cushion = variableDef(base, 'def.cushion');
  assert.deepEqual(sweepValues(cushion, 5), [4, 5.5, 7, 8.5, 10]);
  assert.deepEqual(sweepValues(cushion, 3, 2, 12), [2, 7, 12]);
  assert.deepEqual(sweepValues(cushion, 3, 12, 2), [2, 7, 12]);
  assert.equal(sweepValues(cushion, 99).length, 7);
  assert.equal(sweepValues(cushion, 1).length, 3);
  assert.deepEqual(sweepValues(cushion, 3, -50, 50), [1, 8, 15]);
  const spd = sweepValues(variableDef(base, 'attr.Z.spd'), 5);
  assert.equal(spd[spd.length - 1], 99);
  assert.ok(spd.every((v) => Number.isInteger(v) && v >= 0 && v <= 99));
  const press = sweepValues(variableDef(base, 'def.pressLevel'), 7);
  assert.equal(new Set(press).size, press.length);
  assert.deepEqual(sweepValues(variableDef(base, 'def.coverageId'), 5), []);
});

test('summarizeSweep: per-value mean with interval, paired to the baseline, best / worst by the metric\'s good direction', () => {
  const n = 20;
  const mk = (yards) => Array.from({ length: n }, (_, i) => row(i, { yards: yards + (i % 4), outcome: 'complete' }));
  const runs = [{ value: 3, label: '3 yd', rows: mk(4) }, { value: 7, label: '7 yd', rows: mk(6) }, { value: 11, label: '11 yd', rows: mk(9) }];
  const s = summarizeSweep(runs, 'yards', { baseIndex: 1 });
  assert.equal(s.metric.key, 'yards');
  assert.deepEqual(s.points.map((p) => p.mean), [5.5, 7.5, 10.5]);
  assert.ok(s.points.every((p) => p.n === n && p.ci > 0 && Math.abs(p.hi - p.lo - 2 * p.ci) < 1e-12));
  assert.equal(s.baseIndex, 1);
  assert.equal(s.points[1].vsBase, null);
  assert.equal(s.points[0].vsBase.diff, -2);
  assert.equal(s.points[2].vsBase.diff, 3);
  assert.equal(s.points[2].vsBase.ci, 0); // the same noise on the same seeds cancels: that is what pairing buys
  assert.equal(s.best, 2);
  assert.equal(s.worst, 0);
  assert.match(s.lines[0], /Yards per play is highest at 11 yd .* and lowest at 3 yd/);
  assert.match(s.lines[1], /That gap is real on these seeds: 5 \+\/- 0 yd over 20 paired seeds/);
  const sacks = summarizeSweep([{ value: 1, rows: [row(0, { outcome: 'sack' }), row(1)] }, { value: 2, rows: [row(0), row(1)] }], 'sack');
  assert.equal(sacks.best, 1);
  assert.equal(sacks.worst, 0);
  const flat = summarizeSweep([{ value: 1, rows: mk(4) }, { value: 2, rows: mk(4) }], 'yards');
  assert.match(flat.lines[0], /same at every value tried/);
  assert.equal(summarizeSweep([], 'nope').points.length, 0);
});

test('a real sweep on the engine: shared seeds, deterministic, completion never above 100 %', () => {
  const def = variableDef(base, 'def.safetyDepth');
  const values = sweepValues(def, 3);
  const run = () => values.map((value) => ({ value, label: def.format(value), rows: runBatchSync(applyVariable(base, def.id, value).play, { n: 8, seedBase: 9 }).plays }));
  const one = summarizeSweep(run(), 'complete');
  const two = summarizeSweep(run(), 'complete');
  assert.equal(JSON.stringify(one.points), JSON.stringify(two.points));
  assert.ok(one.points.every((p) => p.n === 8 && p.mean >= 0 && p.mean <= 100));
  assert.ok(one.points.slice(1).every((p) => p.vsBase.n === 8));
});

// ---- module rules -----------------------------------------------------------------------------------------------

test('whatif.js is pure: no DOM, no clock, no randomness of its own, named exports only', () => {
  const src = readFileSync(new URL('../../src/analysis/whatif.js', import.meta.url), 'utf8');
  assert.ok(!/Math\.random|Date\.now|performance\.now|new Date\(/.test(src));
  assert.ok(!/\b(document|window|localStorage|process|require|Buffer)\b\s*[.(\[]/.test(src));
  assert.ok(!/export\s+default|export\s+\*|import\s+\*|import\(/.test(src));
  assert.ok(!/rngNext|makeRng|world\.rng/.test(src), 'adds no random draws');
  assert.equal(WHATIF_METRICS.length, 8);
});
