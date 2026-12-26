import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDiagnostics, filterDiagnostics, diagnosticLabel, DIAGNOSTIC_CATEGORIES, LATE_RECOGNITION_S } from '../../src/analysis/diagnostics.js';
import { buildTelemetry, playerIndex } from '../../src/analysis/telemetry.js';
import { buildReceiverReports } from '../../src/analysis/receiverReport.js';
import { sim, corpus, findPlay, deepFreeze } from './helpers.js';

function diag(p) {
  const telemetry = buildTelemetry(p.recording, p.result, p.events, { play: p.play });
  const receivers = buildReceiverReports(p.recording, p.result, p.events).receivers;
  return buildDiagnostics(p.recording, p.result, p.events, { telemetry, receivers });
}

test('every item is plain English tied to a real tick and real players', () => {
  const cats = DIAGNOSTIC_CATEGORIES.map((c) => c.id);
  let total = 0;
  for (const p of corpus()) {
    const d = diag(p);
    assert.equal(d.ok, true);
    assert.ok(d.items.length >= 3, 'a play always has something to say');
    assert.equal(d.headline, p.events[p.events.length - 1].text);
    let prev = -1;
    const ids = new Set();
    for (const it of d.items) {
      total++;
      assert.ok(it.tick >= prev, 'sorted by time');
      prev = it.tick;
      assert.ok(it.tick >= 0 && it.tick < p.recording.frames.length);
      assert.ok(Math.abs(it.t - (it.tick - p.recording.meta.snapTick) / 60) < 0.011, `${it.title}: t matches tick`);
      assert.ok(['offense', 'defense'].includes(it.side));
      assert.ok(['good', 'bad', 'neutral'].includes(it.tone));
      assert.ok(cats.includes(it.category), it.category);
      assert.ok(it.title.length > 3 && it.text.length > 10);
      assert.ok(!/undefined|NaN|\[object|null/.test(`${it.title} ${it.text}`), `${it.title}: ${it.text}`);
      for (const id of it.players) assert.ok(playerIndex(p.recording, id) >= 0, `${id} in "${it.title}"`);
      assert.ok(!ids.has(it.id));
      ids.add(it.id);
    }
    const c = d.counts;
    assert.equal(c.offenseGood + c.offenseBad + c.defenseGood + c.defenseBad + c.neutral, d.items.length);
    assert.ok(d.offenseSummary.length > 10 && d.defenseSummary.length > 10);
  }
  assert.ok(total > 300);
});

test('logged breakdowns and wins all surface: blown assignments, false steps, pass-offs, pressure, sacks, interceptions', () => {
  const seen = { blown: 0, falseStep: 0, passOff: 0, pressure: 0 };
  for (const p of corpus()) {
    const d = diag(p);
    const has = (pred) => d.items.some(pred);
    for (const e of p.events) {
      if (e.type === 'blown_assignment') {
        seen.blown++;
        assert.ok(has((it) => it.tick === e.tick && it.side === 'defense' && it.tone === 'bad' && it.category === 'assignment' && it.text === e.text && it.players.includes(e.actor)));
      } else if (e.type === 'false_step') {
        seen.falseStep++;
        assert.ok(has((it) => it.tick === e.tick && it.tone === 'bad' && it.category === 'reaction' && it.players.includes(e.actor)));
      } else if (e.type === 'pressure') {
        seen.pressure++;
        assert.ok(has((it) => it.tick === e.tick && it.side === 'defense' && it.tone === 'good' && it.category === 'pressure' && it.players.includes(e.actor)));
      } else if (e.type === 'sack' || e.type === 'interception' || e.type === 'pbu') {
        assert.ok(has((it) => it.tick === e.tick && it.side === 'defense' && it.tone === 'good' && it.players.includes(e.actor) && it.text.includes(e.text)));
      } else if (e.type === 'recognition' && e.data.delay + e.data.reaction >= LATE_RECOGNITION_S) {
        assert.ok(has((it) => it.tick === e.tick && it.title.startsWith('Late reaction') && it.players.includes(e.actor)));
      }
    }
    const firstPressure = p.events.find((e) => e.type === 'pressure');
    if (firstPressure) assert.ok(has((it) => it.title === `Pressure source: ${firstPressure.actor}`));
    seen.passOff += d.items.filter((it) => it.title.startsWith('Clean pass-off')).length;
  }
  assert.ok(seen.pressure > 0 && seen.passOff > 0, JSON.stringify(seen));
});

test('a completion explains the window with defenders measured at the decision tick', () => {
  const p = findPlay((x) => x.result.outcome === 'complete', 'a completion');
  const d = diag(p);
  const why = d.items.find((it) => it.category === 'window' && it.title === `Why ${p.result.targetId} was the throw`);
  assert.ok(why, 'window explanation present');
  assert.equal(why.side, 'offense');
  assert.equal(why.tone, 'good');
  assert.ok(why.players.includes(p.result.targetId));
  assert.ok(why.players.some((id) => p.recording.statics.players.find((x) => x.id === id).team === 'D'), 'names at least one defender');
  const commit = p.events.filter((e) => e.type === 'throw_commit').pop();
  assert.ok(why.text.includes(`${commit.t.toFixed(2)}s`), 'quotes the decision time');
  assert.ok(why.text.includes(`${commit.data.projSep.toFixed(1)} yd of room`), 'quotes the engine\'s projected window');
  assert.ok(d.items.some((it) => it.title === `Catch by ${p.result.targetId}` && it.tone === 'good'));
});

test('defensive successes are explained on plays the defense won', () => {
  const p = findPlay((x) => x.result.outcome === 'sack', 'a sack');
  const d = diag(p);
  const sack = p.events.find((e) => e.type === 'sack');
  const it = d.items.find((x) => x.title === `Sack by ${sack.actor}`);
  assert.ok(it);
  assert.equal(it.tick, sack.tick);
  assert.ok(d.counts.defenseGood >= 2);
  assert.ok(!d.items.some((x) => x.title === 'Clean pocket'));

  const q = findPlay((x) => x.result.outcome === 'interception' || x.events.some((e) => e.type === 'pbu'), 'an interception or pass break-up');
  const dq = diag(q);
  assert.ok(dq.items.some((x) => x.category === 'ball' && x.side === 'defense' && x.tone === 'good'));
});

test('rejected reads credit a coverage defender, never a pass rusher who merely stood close', () => {
  for (const p of corpus()) {
    const d = diag(p);
    for (const it of d.items) {
      const m = /^(\w+) covered: (\w+)$/.exec(it.title);
      if (!m) continue;
      const a = p.recording.statics.assignments[m[2]];
      assert.ok(a && a.type !== 'rush', `${it.title}: ${JSON.stringify(a)}`);
    }
  }
});

test('filter, labels, determinism, read-only and empty input', () => {
  const p = sim(12345, 'cover3');
  const d = diag(p);
  const def = filterDiagnostics(d.items, { side: 'defense' });
  assert.ok(def.length > 0 && def.every((it) => it.side === 'defense'));
  assert.equal(filterDiagnostics(d.items, { side: 'all', tone: 'all', category: 'all' }).length, d.items.length);
  assert.ok(filterDiagnostics(d.items, { category: 'pressure' }).every((it) => it.category === 'pressure'));
  assert.equal(diagnosticLabel({ side: 'defense', tone: 'bad' }), 'Defense error');
  assert.equal(diagnosticLabel({ side: 'offense', tone: 'good' }), 'Offense win');
  assert.equal(diagnosticLabel({ side: 'offense', tone: 'neutral' }), 'Note');
  const frozen = deepFreeze(JSON.parse(JSON.stringify({ recording: p.recording, result: p.result, events: p.events })));
  assert.equal(JSON.stringify(buildDiagnostics(frozen.recording, frozen.result, frozen.events)), JSON.stringify(buildDiagnostics(p.recording, p.result, p.events)));
  assert.equal(buildDiagnostics(null, null, []).ok, false);
});
