// src/ui/features/optimizer/model.js (no DOM) and the pure text helpers of panel.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clonePlay } from '../../src/offense/playbuilder.js';
import { advanceSearch, searchFinished, cancelSearch, searchProgress, VARIATION_KINDS } from '../../src/analysis/optimizer.js';
import { createOptimizerModel, playSignature, coveragesFor, kindsFor, durationText, describeSlot, DEFAULT_MIX, MIX_MAX } from '../../src/ui/features/optimizer/model.js';
import { statsLine, deltaCell, beforeAfter } from '../../src/ui/features/optimizer/panel.js';
import { demoPlay, deepFreeze } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** A stand-in for runner.startSearchJob: runs the job with the real engine in steps the test controls. */
function manualStart() {
  const calls = [];
  const start = (job, opts) => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    const c = {
      job, opts,
      step(n) {
        advanceSearch(job.search, n);
        const p = searchProgress(job.search);
        opts.onProgress(p.done, p.total, 'main');
        if (searchFinished(job.search)) resolve(job);
      },
      finish() { while (!searchFinished(job.search)) advanceSearch(job.search, 50); resolve(job); },
    };
    calls.push(c);
    return { promise, mode: () => 'main', cancel() { cancelSearch(job.search); resolve(job); } };
  };
  return { start, calls };
}

test('settings: defaults, validation, the coverage mix and the kinds of change', () => {
  const m = createOptimizerModel({ startSearchJob: manualStart().start });
  let emits = 0;
  const off = m.subscribe(() => { emits++; });
  assert.deepEqual([m.state.settings.objective, m.state.settings.budget, m.state.settings.opponent], ['yards', 'quick', 'own']);
  assert.equal(coveragesFor(m.state.settings), null, "the play's own coverage by default");
  m.setSetting({ objective: 'points', budget: 'deep', opponent: 'mix' });
  m.setSetting({ objective: 'nope', budget: 'huge', opponent: 'everyone' });
  assert.deepEqual([m.state.settings.objective, m.state.settings.budget, m.state.settings.opponent], ['points', 'deep', 'mix'], 'unknown values are ignored');
  assert.deepEqual(coveragesFor(m.state.settings).map((c) => c.id).sort(), Object.keys(DEFAULT_MIX).sort());
  m.setMix('cover1', 9);
  m.setMix('tampa2', 0);
  m.setMix('not_a_coverage', 3);
  const mix = coveragesFor(m.state.settings);
  assert.equal(mix.find((c) => c.id === 'cover1').weight, MIX_MAX);
  assert.ok(!mix.some((c) => c.id === 'tampa2' || c.id === 'not_a_coverage'));
  for (const id of Object.keys(DEFAULT_MIX)) m.setMix(id, 0);
  assert.equal(coveragesFor(m.state.settings), null, 'an empty mix means the own call');
  assert.deepEqual(kindsFor(m.state.settings), VARIATION_KINDS.map((k) => k.id));
  m.setKind('formation', false);
  m.setKind('bogus', false);
  assert.ok(kindsFor(m.state.settings).indexOf('formation') < 0 && kindsFor(m.state.settings).length === VARIATION_KINDS.length - 1);
  m.setDefenseOption('fronts', true);
  m.setDefenseOption('bogus', true);
  assert.deepEqual(m.optionsFor('defense'), { objective: 'points', budget: 'deep', fronts: true, techniques: true, disguises: false });
  assert.deepEqual(m.optionsFor('offense').kinds, kindsFor(m.state.settings));
  assert.ok(emits >= 8);
  off();
  const before = emits;
  m.setKind('formation', true);
  assert.equal(emits, before, 'unsubscribed');
});

test('estimate: counts the legal variations and the simulations for the chosen settings', () => {
  const m = createOptimizerModel({ startSearchJob: manualStart().start });
  const play = deepFreeze(demoPlay());
  const quick = m.estimate(play);
  assert.ok(quick.offense.variations > 50 && quick.offense.plays > 400);
  assert.ok(quick.defense.calls >= 10 && quick.defense.plays > 100);
  m.setSetting({ budget: 'standard' });
  assert.ok(m.estimate(play).offense.plays > quick.offense.plays);
  m.setSetting({ budget: 'quick', opponent: 'mix' });
  assert.equal(m.estimate(play).offense.scenarios, 4);
  for (const k of VARIATION_KINDS) m.setKind(k.id, k.id === 'protection');
  assert.equal(m.estimate(play).offense.variations, 5);
});

test('run: progress, the ranking so far, done; a frozen store play is never mutated; a changed play makes the result stale', async () => {
  let clock = 1000;
  const ms = manualStart();
  const m = createOptimizerModel({ startSearchJob: ms.start, now: () => clock });
  for (const k of VARIATION_KINDS) m.setKind(k.id, k.id === 'protection');
  const play = deepFreeze(demoPlay());
  const states = [];
  m.subscribe((s) => states.push(s.offense.status));
  const p = m.run('offense', play);
  assert.equal(m.state.offense.status, 'running');
  assert.equal(m.running('offense'), true);
  assert.ok(m.state.offense.total > 100);
  assert.equal(m.state.offense.result.status, 'running');
  assert.equal(await m.run('offense', play), null, 'a second run while one is going is ignored');
  assert.equal(ms.calls.length, 1);
  clock += 2000;
  ms.calls[0].step(6);
  assert.equal(m.state.offense.done, 6);
  assert.equal(m.state.offense.result.plays, 6, 'the partial result is refreshed while running');
  assert.match(describeSlot(m.state.offense, clock).text, /^Searching: 6 of about \d+ simulations on this page \(slower\) - 3 per second, about .* left\.$/);
  clock += 3000;
  ms.calls[0].finish();
  const res = await p;
  assert.equal(res.status, 'done');
  assert.equal(m.state.offense.status, 'done');
  assert.equal(m.state.offense.result, res);
  assert.equal(m.state.offense.done, res.plays);
  assert.equal(m.state.offense.total, res.plays);
  assert.equal(m.state.offense.elapsedMs, 5000);
  assert.equal(describeSlot(m.state.offense, clock).text, `Done: ${res.plays} simulations in 5 s.`);
  assert.equal(describeSlot(m.state.offense, clock).fraction, 1);
  assert.equal(m.running('offense'), false);
  assert.equal(res.ranked.length >= 5, true);
  assert.equal(m.isStale('offense', play), false);
  const renamed = clonePlay(play);
  renamed.name = 'Another name';
  assert.equal(m.isStale('offense', renamed), false, 'renaming the play does not invalidate the numbers');
  const edited = clonePlay(play);
  edited.offense.players.find((x) => x.id === 'Z').route.params.depth += 1;
  assert.equal(m.isStale('offense', edited), true);
  assert.equal(m.isStale('defense', edited), false, 'nothing has run there yet');
  assert.notEqual(playSignature(play), playSignature(edited));
  assert.ok(states.indexOf('running') >= 0 && states[states.length - 1] === 'done');
});

test('cancel keeps the partial result; the two searches are independent; errors are reported, not thrown', async () => {
  const ms = manualStart();
  const m = createOptimizerModel({ startSearchJob: ms.start });
  const play = demoPlay();
  const pd = m.run('defense', play);
  const po = m.run('offense', play);
  assert.equal(ms.calls.length, 2);
  assert.equal(ms.calls[0].job.kind, 'counterplay');
  assert.equal(ms.calls[1].job.kind, 'optimizer');
  ms.calls[0].step(5);
  m.cancel('defense');
  const d = await pd;
  assert.equal(d.status, 'cancelled');
  assert.equal(d.plays, 5);
  assert.equal(m.state.defense.status, 'cancelled');
  assert.match(describeSlot(m.state.defense, 0).text, /^Cancelled after 5 simulations/);
  assert.equal(m.state.offense.status, 'running', 'the other search goes on');
  m.cancel('offense');
  assert.equal((await po).status, 'cancelled');

  const broken = clonePlay(play);
  broken.offense.players.pop();
  assert.equal(await m.run('offense', broken), null);
  assert.equal(m.state.offense.status, 'error');
  assert.match(describeSlot(m.state.offense, 0).text, /^The search failed: The play cannot be simulated/);

  const failing = createOptimizerModel({ startSearchJob: () => ({ promise: Promise.reject(new Error('worker exploded')), mode: () => 'worker', cancel() {} }) });
  assert.equal(await failing.run('defense', play), null);
  assert.equal(failing.state.defense.status, 'error');
  assert.equal(failing.state.defense.error, 'worker exploded');
});

test('text helpers', () => {
  assert.equal(durationText(45200), '45 s');
  assert.equal(durationText(80000), '1 min 20 s');
  assert.deepEqual(describeSlot({ status: 'idle' }, 0), { text: '', fraction: 0 });
  assert.equal(beforeAfter('Completion', 66.4, 71, '%'), 'Completion 66% to 71%');
  assert.equal(beforeAfter('yards per play', 6.04, 7.96, 'yd'), 'yards per play 6.0 to 8.0');
  assert.equal(deltaCell({ n: 16, diff: 1.94, ci: 0.6 }, 1, false), '+1.9');
  assert.equal(deltaCell({ n: 40, diff: -0.42, ci: 0.61 }, 1, true), '-0.4 \u00b1 0.6');
  assert.equal(deltaCell(null, 1, true), '-');
  assert.equal(deltaCell({ n: 0, diff: 0, ci: 0 }, 1, false), '-');
  const side = { completionPct: 60, yardsPerPlay: 5, explosivePct: 10, intPct: 2, sackPct: 6 };
  assert.equal(statsLine({ n: 0, baseline: side, variant: side }), '');
  assert.match(statsLine({ n: 24, baseline: side, variant: { ...side, completionPct: 70 } }), /^Completion 60% to 70% \u00b7 yards per play 5\.0 to 5\.0 .* \(current play first; 24 paired seeds\)$/);
});

test('feature files follow the UI module rules', () => {
  const dir = path.join(here, '..', '..', 'src', 'ui', 'features', 'optimizer');
  const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.deepEqual(files.sort(), ['index.js', 'model.js', 'panel.js', 'runner.js']);
  for (const f of files) {
    const src = readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/export\s+default|export\s+\*|import\s+\*\s+as|\bimport\s*\(|\binnerHTML\b|Math\.random|\bprocess\.|\brequire\(/.test(src), `${f}: module rules`);
    for (const mm of src.matchAll(/^import\s[^;]*?from\s+'([^']+)';/gm)) {
      assert.ok(/^\.\.?\//.test(mm[1]) && mm[1].endsWith('.js'), `${f}: import ${mm[1]}`);
      assert.ok(!/\/sim\/|\/core\/engine/.test(mm[1]), `${f}: the UI does not import the engine (${mm[1]})`);
    }
  }
  const css = readFileSync(path.join(dir, '..', '..', 'styles', 'optimizer.css'), 'utf8');
  for (const line of css.split('\n')) {
    if (!line.trim() || line.startsWith('/*') || !line.includes('{')) continue;
    for (const sel of line.slice(0, line.indexOf('{')).split(',')) assert.ok(/\.gl-optimizer/.test(sel), `selector not scoped to the feature: ${sel.trim()}`);
  }
  assert.ok(!/url\(|@import|@font-face/.test(css), 'no external resources');
});
