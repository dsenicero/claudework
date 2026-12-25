// Self-checks the diagnostics panel runs in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clonePlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';
import { deepFreeze, mutateDefense } from '../../src/ui/store.js';
import { PACKAGES } from '../../src/defense/personnel.js';
import { recordingHash } from '../../src/analysis/labDiagnostics.js';
import {
  determinismCheck, INTEGRITY_CHECKS, runIntegrityCheck, paramSensitivity, probePlayFor, createBenchmark, benchmarkRates,
} from '../../src/analysis/labChecks.js';
import { basePlay, withCoverage } from './helpers.js';

test('determinismCheck: same play + same seed twice gives one fingerprint', () => {
  const play = basePlay();
  const r = determinismCheck(play, 4242);
  assert.equal(r.equal, true);
  assert.equal(r.hashA, r.hashB);
  assert.equal(r.seed, 4242);
  assert.equal(r.hashA, recordingHash(runPlay(clonePlay(play), { seed: 4242, record: true }).recording));
  assert.notEqual(determinismCheck(play, 4243).hashA, r.hashA);
  assert.equal(determinismCheck(play).seed, play.seed, 'defaults to the play\'s own seed');
});

test('integrity quick-check: every check passes on the demo play and says why', { timeout: 120000 }, () => {
  const play = deepFreeze(basePlay()); // the store hands the checks a frozen play
  const ids = [];
  for (const c of INTEGRITY_CHECKS) {
    const r = runIntegrityCheck(c.id, play, play.seed, null);
    ids.push(c.id);
    assert.equal(r.pass, true, `${c.id}: ${r.detail}`);
    assert.ok(r.detail.length > 30, `${c.id}: explains itself`);
  }
  assert.deepEqual(ids, ['same-seed', 'seed-matters', 'replay-read-only', 'attribute-live', 'param-live', 'batch-from-rows', 'tampa-mike']);
});

test('replay check uses the recording on screen and catches one that does not belong to the play', () => {
  const play = basePlay();
  const rec = deepFreeze(runPlay(clonePlay(play), { seed: 77, record: true }).recording);
  const ok = runIntegrityCheck('replay-read-only', play, 77, { recording: rec, recordingPlay: play, recordingSeed: 77 });
  assert.equal(ok.pass, true, ok.detail);
  assert.match(ok.detail, /on screen/);
  const wrong = runIntegrityCheck('replay-read-only', play, 77, { recording: rec, recordingPlay: play, recordingSeed: 78 });
  assert.equal(wrong.pass, false);
  assert.match(wrong.detail, /no longer matches/);
});

test('checks never throw: unknown ids and broken plays are reported as failures', () => {
  assert.equal(runIntegrityCheck('nope', basePlay(), 1).pass, false);
  const r = runIntegrityCheck('same-seed', { offense: null }, 1);
  assert.equal(r.pass, false);
  assert.match(r.detail, /crashed/);
});

test('tampa check copes with every defensive package: a verdict with numbers or a skip, never a crash', { timeout: 120000 }, () => {
  for (const pkg of PACKAGES) {
    const play = withCoverage('cover3', (p) => { mutateDefense(p, { personnel: pkg.id }); });
    const r = runIntegrityCheck('tampa-mike', play, 5);
    assert.ok(!/crashed/.test(r.detail), `${pkg.id}: ${r.detail}`);
    assert.ok(r.pass === null ? /Skipped/.test(r.detail) : /yd in Tampa 2/.test(r.detail), `${pkg.id}: ${r.detail}`);
  }
});

test('paramSensitivity: counts, reference cache, and the caller\'s play is untouched', () => {
  const play = deepFreeze(basePlay());
  const cache = {};
  const r = paramSensitivity(play, 'topSpeedScale', { seeds: [5, 6], refCache: cache });
  assert.equal(r.runs, 4);
  assert.equal(r.changed, 4);
  assert.equal(r.live, true);
  assert.deepEqual(Object.keys(cache).sort(), ['seed:5', 'seed:6']);
  const again = paramSensitivity(play, 'topSpeedScale', { seeds: [5, 6], refCache: cache });
  assert.deepEqual(again, r, 'the cached reference gives the same answer');
  assert.deepEqual(play.params, {});
  assert.throws(() => paramSensitivity(play, 'nope'), /unknown parameter/);
  const one = paramSensitivity(play, 'gravity', { seeds: [5], values: [10.725, 12] });
  assert.equal(one.runs, 1, 'the current value is not tested against itself');
  const windy = probePlayFor(play, 'windEffect');
  assert.ok(Math.abs(windy.situation.weather.windX) > 0);
  assert.equal(play.situation.weather.windX, 0);
  assert.deepEqual(probePlayFor(play, 'gravity').situation, play.situation);
});

test('benchmark job: runs exactly the plays asked for; rates are plain arithmetic', () => {
  const job = createBenchmark(basePlay(), 5, 100);
  assert.equal(job.total, 5);
  assert.equal(job.advance(2), 2);
  assert.equal(job.done(), 2);
  assert.equal(job.advance(10), 3);
  assert.equal(job.advance(10), 0);
  const s = job.summary();
  assert.equal(s.n, 5);
  assert.equal(Object.values(s.outcomes).reduce((a, b) => a + b, 0), 5);
  assert.deepEqual(benchmarkRates(40, 800), { msPerPlay: 20, playsPerSecond: 50 });
  assert.deepEqual(benchmarkRates(0, 0), { msPerPlay: 0, playsPerSecond: 0 });
});
