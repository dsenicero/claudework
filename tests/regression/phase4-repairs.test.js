// Phase 4 integration repairs: one test per audit finding that was fixed in the engine, the play contract or the
// lab models. (The phone-layout findings are pinned by browser checks in tests/ui/smoke.checks.mjs.)
// Run: node --test "tests/regression/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlay } from '../../src/sim/engine.js';
import {
  buildPlay, defaultPlay, clonePlay, normalizePlay, validatePlay, normalizeLosses,
  ROUTE_MAX_POINTS, PROGRESSION_MAX, TAGS_MAX, TEXT_MAX,
} from '../../src/offense/playbuilder.js';
import { importPlayValue } from '../../src/ui/features/playbook/exchange.js';
import { createLabModel } from '../../src/ui/features/montecarlo/model.js';
import { SETTLE_BACK_MAX } from '../../src/sim/routeRunner.js';
import { SETTLED_LEAD_SEC, SETTLED_LEAD_FRAC } from '../../src/sim/qbEval.js';
import { SITTING_YD, SITTING_SPEED } from '../../src/sim/qbBrain.js';
import { LAST_OUTFLANK_MARGIN } from '../../src/sim/pursuit.js';
import { DEEP_CARRY_YD, DEEP_CARRY_MIN_DEPTH, DEEP_INCOMING_VY } from '../../src/sim/coverageBrain.js';
import { buildTelemetry } from '../../src/analysis/telemetry.js';
import { candidateScoresAt } from '../../src/analysis/labDiagnostics.js';
import { MOBILE_QUERY, LANDSCAPE_QUERY } from '../../src/ui/layout.js';

function batch(play, n, seed0) {
  const out = [];
  for (let s = 0; s < n; s++) out.push(runPlay(play, { seed: seed0 + s }));
  return out;
}
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];

// ---- edge-1: a settled hitch is a completion for yards, not a 0-yard throw at a receiver drifting back --------------
test('edge-1 settle: a hitch that has settled is thrown to where he sits (completions for positive yards)', () => {
  assert.ok(SETTLE_BACK_MAX <= 1, 'a settling receiver may not slide back toward the line by more than a yard');
  assert.ok(SETTLED_LEAD_SEC > 0 && SETTLED_LEAD_FRAC > 0 && SETTLED_LEAD_FRAC < 1);
  for (const conceptId of ['smash', 'spacing']) {
    const play = buildPlay({ conceptId, defense: { coverageId: 'cover3' } });
    const hitch = {};
    for (const p of play.offense.players) if (p.route && p.route.name === 'hitch') hitch[p.id] = true;
    const thrown = batch(play, 60, 7000).map((r) => r.result).filter((r) => hitch[r.targetId]);
    assert.ok(thrown.length >= 20, `${conceptId}: the hitch is thrown (${thrown.length} of 60)`);
    const done = thrown.filter((r) => r.outcome === 'complete');
    assert.ok(done.length / thrown.length > 0.6, `${conceptId}: hitches are mostly completed (${done.length}/${thrown.length})`);
    assert.ok(median(done.map((r) => r.yards)) >= 2.5, `${conceptId}: a completed hitch gains yards (median ${median(done.map((r) => r.yards))})`);
  }
});

// ---- edge-1: the deep-third defender carries / meets a deep route instead of watching it go by ----------------------
test('edge-1 deep zones: a post against Cover 3 is contested (incompletions and interceptions happen)', () => {
  assert.ok(DEEP_CARRY_YD > 0 && DEEP_CARRY_MIN_DEPTH > 0 && DEEP_INCOMING_VY > 0);
  const play = buildPlay({ conceptId: 'levels', defense: { coverageId: 'cover3' } });
  const post = play.offense.players.find((p) => p.route && p.route.name === 'post');
  assert.ok(post, 'Levels has a post');
  const thrown = batch(play, 80, 7000).map((r) => r.result).filter((r) => r.targetId === post.id);
  assert.ok(thrown.length >= 30, `the post is thrown (${thrown.length})`);
  const failed = thrown.filter((r) => r.outcome !== 'complete').length;
  assert.ok(failed / thrown.length >= 0.25, `the deep defenders contest it: ${failed} of ${thrown.length} not completed`);
});

test('pursuit: the outflank margin of the last defender is a positive distance', () => {
  assert.ok(LAST_OUTFLANK_MARGIN > 0 && LAST_OUTFLANK_MARGIN < 10);
});

// ---- edge-6: a throwaway is not "into the ground" when it can be caught, and an interception names the receiver ------
test('edge-6 throwaway: no event says "into the ground"; every interception names an intended receiver', () => {
  let ints = 0;
  for (const [conceptId, coverageId] of [['scissors', 'cover3'], ['levels', 'cover3'], ['dagger', 'cover1'], ['four_verticals', 'tampa2']]) {
    const play = buildPlay({ conceptId, defense: { coverageId } });
    for (const run of batch(play, 60, 1100)) {
      const events = (run.recording && run.recording.events) || run.events || run.result.events || [];
      for (const e of events) assert.ok(!/into the ground/.test(e.text || ''), `${conceptId} vs ${coverageId}: "${e.text}"`);
      if (run.result.outcome === 'interception') {
        ints++;
        assert.ok(run.result.targetId, `${conceptId} vs ${coverageId}: an interception has an intended receiver`);
      }
    }
  }
  assert.ok(ints > 0, 'the sample contains interceptions');
});

// ---- spec-9: "sitting on" is only said of a defender who is actually near and slow ---------------------------------
test('spec-9 wording: the QB log says a defender is "sitting on" a route only inside the sitting distance', () => {
  assert.ok(SITTING_YD <= 4 && SITTING_SPEED <= 4);
  const run = runPlay(defaultPlay(), { seed: 12345 });
  const events = (run.recording && run.recording.events) || run.events || [];
  for (const e of events) {
    const m = /(\d+(?:\.\d+)?) yd from the break point now/.exec(e.text || '');
    if (m && Number(m[1]) > SITTING_YD) assert.ok(!/sitting on/.test(e.text), e.text);
  }
});

// ---- spec-7: both estimates are shown, each labelled with the moment it belongs to ---------------------------------
test('spec-7 telemetry: completion / interception estimates exist for the decision AND for the release, labelled', () => {
  const play = defaultPlay();
  let checked = 0;
  for (let s = 0; s < 12 && checked < 3; s++) {
    const run = runPlay(play, { seed: 12345 + s, record: true });
    if (!run.result.targetId || run.result.outcome === 'sack') continue;
    const t = buildTelemetry(run.recording, run.result, run.recording.events);
    const rows = JSON.stringify(t);
    assert.match(rows, /at the decision/);
    assert.match(rows, /at release/);
    assert.match(rows, /"comp-rel"/);
    assert.match(rows, /"int-rel"/);
    checked++;
  }
  assert.ok(checked > 0);
});

// ---- spec-9e: after the ball is gone there is no "current read" ---------------------------------------------------
test('spec-9 diagnostics: candidate scores after the release are marked released and name no current read', () => {
  const run = runPlay(defaultPlay(), { seed: 12345, record: true });
  const rec = run.recording;
  const last = rec.frames.length - 1;
  const end = candidateScoresAt(rec, last);
  assert.equal(end.released, true);
  const rows = end.rows || end.candidates || [];
  for (const r of rows) assert.ok(!r.isRead, 'no receiver is "the read" once the ball is out');
  const early = candidateScoresAt(rec, rec.meta.snapTick + 5);
  assert.equal(!!early.released, false);
});

// ---- edge-2: an absurd file is cut down to something the editor can hold ------------------------------------------
test('edge-2 import caps: route points, progression, tags and strings are capped; the import says what was cut', () => {
  const raw = JSON.parse(JSON.stringify(defaultPlay()));
  const x = raw.offense.players.find((p) => p.id === 'X');
  x.route.points = Array.from({ length: 20000 }, (_, i) => ({ dx: 1 + i * 0.001, dy: 0 }));
  x.name = 'n'.repeat(100000);
  x.label = 'l'.repeat(1000);
  raw.id = 'i'.repeat(100000);
  raw.name = 'p'.repeat(100000);
  raw.tags = Array.from({ length: 5000 }, (_, i) => `tag${i}`);
  raw.offense.protection.notes = 'z'.repeat(100000);
  raw.offense.qb.progression = Array.from({ length: 5000 }, () => ({ targetId: 'X', kind: 'read' }));
  const play = normalizePlay(raw);
  const nx = play.offense.players.find((p) => p.id === 'X');
  assert.equal(nx.route.points.length, ROUTE_MAX_POINTS);
  assert.ok(nx.name.length <= TEXT_MAX.name && nx.label.length <= TEXT_MAX.label);
  assert.ok(play.id.length <= TEXT_MAX.id && play.name.length <= TEXT_MAX.name);
  assert.equal(play.tags.length, TAGS_MAX);
  assert.ok(play.offense.protection.notes.length <= TEXT_MAX.notes);
  assert.ok(play.offense.qb.progression.length <= PROGRESSION_MAX);
  assert.ok(JSON.stringify(play).length < 60000, 'the normalized play is small again');
  assert.deepEqual(validatePlay(play), []);
  // consecutive duplicate points are not legs
  const dup = JSON.parse(JSON.stringify(defaultPlay()));
  const dx = dup.offense.players.find((p) => p.id === 'X');
  const n0 = dx.route.points.length;
  dx.route.points = dx.route.points.flatMap((q) => [q, { ...q }, { ...q }]);
  assert.equal(normalizePlay(dup).offense.players.find((p) => p.id === 'X').route.points.length, n0);
  // validatePlay refuses an over-long route that reaches it without normalizePlay
  const long = clonePlay(defaultPlay());
  const lx = long.offense.players.find((p) => p.id === 'X');
  lx.route.points = Array.from({ length: ROUTE_MAX_POINTS + 1 }, (_, i) => ({ dx: 1 + i * 0.5, dy: 0, cut: 'sharp', speed: 1 }));
  assert.ok(validatePlay(long).some((p) => /at most 32/.test(p)));
  // the importer reports it
  const res = importPlayValue(raw);
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => /20000 points; only the first 32/.test(w)), res.warnings.join(' | '));
  assert.ok(res.warnings.some((w) => /tags/.test(w)));
  assert.deepEqual(normalizeLosses(defaultPlay()), [], 'an ordinary play loses nothing');
});

// ---- edge-5: a hand-written override the editor would accept is kept ------------------------------------------------
test('edge-5 overrides: partial hand-written assignments are completed, not dropped; a hopeless one is reported', () => {
  const raw = JSON.parse(JSON.stringify(defaultPlay()));
  raw.defense.overrides = {
    MIKE: { type: 'rush', lane: 'A_L' }, WILL: { type: 'man', targetId: 'RB' }, FS: { type: 'zone', zone: 'deep_half_L' },
    SS: { type: 'spy', targetId: 'QB' }, NB: { type: 'bogus' },
  };
  const res = importPlayValue(raw);
  assert.equal(res.ok, true);
  const by = {};
  for (const p of res.play.defense.players) by[p.id] = p.assignment;
  assert.equal(by.MIKE.type, 'rush');
  assert.equal(by.WILL.type, 'man');
  assert.equal(by.WILL.targetId, 'RB');
  assert.equal(by.FS.type, 'zone');
  assert.equal(by.FS.zone, 'deep_half_L');
  assert.equal(by.SS.type, 'spy');
  assert.notEqual(by.NB.type, 'bogus');
  assert.ok(res.warnings.some((w) => /custom assignment for NB was dropped/.test(w)), res.warnings.join(' | '));
  assert.equal(res.warnings.filter((w) => /custom assignment/.test(w)).length, 1);
  assert.equal(runPlay(res.play, { seed: 5 }).result.outcome.length > 0, true, 'the play simulates');
});

// ---- edge-3: the batch lab uses the same gate as Run ---------------------------------------------------------------
test('edge-3 Monte Carlo: a play Run refuses is refused by the batch and the matrix, with the reason, and never started', () => {
  const bad = clonePlay(defaultPlay());
  const x = bad.offense.players.find((p) => p.id === 'X');
  x.onLine = false;
  x.align.dx = -3;
  const problems = validatePlay(bad);
  assert.ok(problems.length > 0 && /illegal formation/.test(problems[0]), 'the fixture is an illegal formation');
  let started = 0;
  const model = createLabModel({ startBatch: () => { started++; throw new Error('must not start'); } });
  model.set({ n: 50, seedBase: 1 });
  assert.equal(model.runBatch(bad), null);
  assert.equal(model.state.batch.status, 'error');
  assert.match(model.state.batch.error, /cannot be simulated: illegal formation/);
  assert.equal(model.runMatrix(bad, ['cover1', 'cover3']), null);
  assert.equal(model.state.matrix.status, 'error');
  assert.equal(started, 0);
});

// ---- mobile-1: a short viewport is a phone, whatever its width -----------------------------------------------------
test('mobile-1 layout: the phone layout is chosen by width OR by a short height; landscape is detected separately', () => {
  assert.match(MOBILE_QUERY, /max-width:\s*899\.98px/);
  assert.match(MOBILE_QUERY, /,\s*\(max-height:\s*599\.98px\)/);
  assert.match(LANDSCAPE_QUERY, /orientation:\s*landscape/);
});
