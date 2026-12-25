// Defensive Conflict Analyzer - the DOM-free part of the UI feature (src/ui/features/conflict/model.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';
import {
  analysisFor, conflictReducers, conflictState, findItem, focusedItem, jumpTick, measurementOf, playersOf, resetAnalysisCache,
  setMeasurement, sourceFor, windowText,
} from '../../src/ui/features/conflict/model.js';

const play = buildPlay({ conceptId: 'flood', defense: { coverageId: 'cover3' } });
const base = (extra) => ({ play, mode: 'design', sim: { recording: null, stale: false, play: null }, selection: {}, ...extra });

test('slice: defaults, reducers validate their input and keep identity when nothing changes', () => {
  const s0 = base();
  assert.deepEqual(conflictState(s0), { focusId: null, source: 'auto', n: 20 });
  const s1 = conflictReducers['conflict/focus'](s0, { id: 'high_low:WILL:X+RB' });
  assert.equal(s1.conflict.focusId, 'high_low:WILL:X+RB');
  assert.equal(conflictReducers['conflict/focus'](s1, { id: 'high_low:WILL:X+RB' }), s1);
  assert.equal(conflictReducers['conflict/focus'](s1, { id: 7 }).conflict.focusId, null);
  assert.equal(conflictReducers['conflict/source'](s1, { source: 'nonsense' }), s1);
  assert.equal(conflictReducers['conflict/source'](s1, { source: 'design' }).conflict.source, 'design');
  assert.equal(conflictReducers['conflict/n'](s1, { n: 5000 }), s1);
  assert.equal(conflictReducers['conflict/n'](s1, { n: 100 }).conflict.n, 100);
  assert.equal(s0.conflict, undefined, 'reducers do not mutate');
});

test('source: a recording is only read when it is a run of the play on screen', () => {
  const run = runPlay(play, { seed: 7 });
  const sim = { recording: run.recording, stale: false, play };
  assert.equal(sourceFor(base()), 'design');
  assert.equal(sourceFor(base({ sim })), 'design', 'auto in design mode projects the design');
  assert.equal(sourceFor(base({ sim, mode: 'replay' })), 'recording');
  assert.equal(sourceFor(base({ sim: { ...sim, stale: true }, mode: 'replay' })), 'design', 'a stale run is not analysed as this play');
  assert.equal(sourceFor(base({ sim, conflict: { focusId: null, source: 'recording', n: 20 } })), 'recording');
  assert.equal(sourceFor(base({ sim, mode: 'replay', conflict: { focusId: null, source: 'design', n: 20 } })), 'design');
  assert.equal(sourceFor(base({ conflict: { focusId: null, source: 'recording', n: 20 } })), 'design', 'no run yet');
});

test('analysis is memoised per play / recording object and re-run when either changes', () => {
  resetAnalysisCache();
  let calls = 0;
  const fake = (p, o) => { calls++; return { ok: true, mode: o.recording ? 'recording' : 'design', conflicts: [], mismatches: [] }; };
  const s = base();
  const a = analysisFor(s, fake);
  assert.equal(analysisFor(s, fake), a);
  assert.equal(calls, 1);
  analysisFor(base({ play: buildPlay({ conceptId: 'smash', defense: { coverageId: 'cover2' } }) }), fake);
  assert.equal(calls, 2);
  const run = runPlay(play, { seed: 7 });
  const r = base({ mode: 'replay', sim: { recording: run.recording, stale: false, play } });
  assert.equal(analysisFor(r, fake).mode, 'recording');
  analysisFor(r, fake);
  assert.equal(calls, 3);
  assert.equal(analysisFor({ play: null }).ok, false);
  resetAnalysisCache();
});

test('focus lookup, players, window text and the replay jump', () => {
  resetAnalysisCache();
  const s = base();
  const analysis = analysisFor(s);
  assert.ok(analysis.ok && analysis.conflicts.length > 0);
  const c = analysis.conflicts[0];
  assert.equal(findItem(analysis, c.id), c);
  assert.equal(findItem(analysis, 'nope'), null);
  assert.equal(focusedItem(base({ conflict: { focusId: c.id, source: 'auto', n: 20 } })), c);
  assert.equal(focusedItem(base({ conflict: { focusId: 'rub:CB1:X+H', source: 'auto', n: 20 } })), null, 'a focus from another play matches nothing');
  const ids = playersOf(c);
  assert.equal(ids[0], c.defenderId);
  for (const id of c.receiverIds) assert.ok(ids.includes(id));
  assert.equal(new Set(ids).size, ids.length);
  assert.match(windowText(c), /^\d\.\d(\u2013\d\.\d)? s$/);
  const run = runPlay(play, { seed: 7 });
  const { snapTick, dt } = run.recording.meta;
  assert.equal(jumpTick(run.recording, 2), Math.round(snapTick + 2 / dt));
  assert.equal(jumpTick(run.recording, 999), run.recording.frames.length - 1);
  assert.equal(jumpTick(run.recording, -999), 0);
  assert.equal(jumpTick(null, 2), 0);
});

test('measurements are kept per play object and conflict id', () => {
  const other = buildPlay({ conceptId: 'mesh', defense: { coverageId: 'cover1' } });
  assert.equal(measurementOf(play, 'x'), null);
  const rec = setMeasurement(play, 'x', { status: 'running' });
  assert.equal(measurementOf(play, 'x'), rec);
  assert.equal(measurementOf(play, 'y'), null);
  assert.equal(measurementOf(other, 'x'), null, 'an edited play starts clean');
});
