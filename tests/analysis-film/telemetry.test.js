import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTelemetry, keyTicks, receiverSeries, intervalsWhere, tickTime, eligibleIds, nearestDefenderAt, distAt, playerIndex,
  txtTime, txtYd, txtPct, WINDOW_OPEN_SCORE,
} from '../../src/analysis/telemetry.js';
import { sim, corpus, findPlay, deepFreeze } from './helpers.js';

test('formatters', () => {
  assert.equal(txtTime(2.613), '2.61s');
  assert.equal(txtYd(3.14), '3.1 yd');
  assert.equal(txtPct(0.47), '47%');
  assert.equal(txtTime(undefined), '-');
  assert.equal(txtYd(NaN), '-');
});

test('intervalsWhere finds runs, splits on gaps and reports inclusive durations', () => {
  const rec = { meta: { dt: 1 / 60, snapTick: 0 } };
  const ticks = [10, 11, 12, 13, 14, 15, 20, 21, 22];
  const on = [1, 1, 1, 0, 1, 1, 1, 1, 0];
  const iv = intervalsWhere(rec, ticks, (i) => on[i]);
  assert.deepEqual(iv.map((x) => [x.tick0, x.tick1]), [[10, 12], [14, 15], [20, 21]]);
  assert.equal(iv[0].dur, 0.05);
  assert.equal(iv[0].t0, tickTime(rec, 10));
});

test('telemetry copies the engine result and never contradicts it', () => {
  for (const p of corpus()) {
    const t = buildTelemetry(p.recording, p.result, p.events, { play: p.play });
    assert.equal(t.ok, true);
    assert.equal(t.outcome, p.result.outcome);
    assert.equal(t.result, p.result);
    assert.deepEqual(t.readSequence, p.result.readSequence);
    const rows = Object.fromEntries(t.sections.flatMap((s) => s.rows.map((r) => [`${s.id}.${r.key}`, r])));
    assert.equal(rows['result.yards'].value, txtYd(p.result.yards));
    assert.equal(rows['result.air'].value, txtYd(p.result.airYards));
    assert.equal(rows['result.yac'].value, txtYd(p.result.yac));
    if (typeof p.result.timeToThrow === 'number') assert.equal(rows['qb.ttt'].value, txtTime(p.result.timeToThrow));
    else assert.equal(rows['qb.ttt'].value, 'No throw');
    if (typeof p.result.timeToPressure === 'number') assert.equal(rows['qb.ttp'].value, txtTime(p.result.timeToPressure));
    assert.equal(rows['qb.pocket'].value, txtTime(p.result.pocketDuration));
    assert.equal(rows['coverage.called'].value.length > 0, true);
    for (const s of t.sections) {
      for (const r of s.rows) {
        assert.equal(typeof r.value, 'string');
        assert.ok(!/undefined|NaN|\[object/.test(r.value), `${s.id}.${r.key}: ${r.value}`);
        if (r.tick !== undefined) assert.ok(r.tick >= 0 && r.tick < p.recording.frames.length, `${s.id}.${r.key} tick in range`);
        if (r.players) for (const id of r.players) assert.ok(playerIndex(p.recording, id) >= 0, `${id} is a player`);
      }
    }
  }
});

test('throw numbers are measured at the recorded ticks', () => {
  const p = findPlay((x) => x.result.outcome === 'complete', 'a completion');
  const t = buildTelemetry(p.recording, p.result, p.events);
  const kt = t.ticks;
  const release = p.events.filter((e) => e.type === 'throw_release').pop();
  const caught = p.events.find((e) => e.type === 'catch');
  assert.equal(kt.throwTick, release.tick);
  assert.equal(kt.catchTick, caught.tick);
  assert.equal(kt.arrivalTick, caught.tick);
  assert.equal(t.throw.targetId, p.result.targetId);
  assert.equal(t.throw.releaseT, release.t);
  // separation at release = the frame metric at that tick = geometric distance to the recorded nearest defender
  const nd = nearestDefenderAt(p.recording, p.result.targetId, release.tick);
  assert.equal(t.throw.sepAtRelease, nd.dist);
  const geo = distAt(p.recording, release.tick, playerIndex(p.recording, p.result.targetId), nd.idx);
  // (the metric is sampled inside the tick, before that tick's movement is integrated: allow one tick of closing speed)
  assert.ok(Math.abs(geo - nd.dist) < 0.4, `metric ${nd.dist} vs geometry ${geo}`);
  const commit = p.events.filter((e) => e.type === 'throw_commit' && e.tick <= release.tick).pop();
  assert.equal(t.throw.estCompletionProb, commit.data.compProb);
  assert.equal(t.throw.windowYards, commit.data.projSep);
  assert.equal(t.throw.speed, release.data.speed);
});

test('a sack has no throw section, a sack rusher and a pressure timeline up to the sack', () => {
  const p = findPlay((x) => x.result.outcome === 'sack', 'a sack');
  const t = buildTelemetry(p.recording, p.result, p.events);
  assert.equal(t.throw, null);
  assert.equal(t.sections.find((s) => s.id === 'throw'), undefined);
  const sack = p.events.find((e) => e.type === 'sack');
  assert.equal(t.ticks.qbEndTick, sack.tick);
  const rusher = t.protection.find((r) => r.id === sack.actor);
  assert.equal(rusher.result, 'sack');
  assert.equal(t.pressure.ticks[t.pressure.ticks.length - 1], sack.tick);
  assert.ok(t.pressure.minDist < 2.5);
  // (final pass, phase 4: the fixture is now a play in which MIKE gets to 0.7 yd, misses the sack, and LE finishes
  // it - the defender who came closest is not always the sacker. What must hold: the sacker himself got to tackling
  // distance, and the overall closest approach is no further than his.)
  assert.ok(rusher.minDist < 2.5, `the sacker's closest approach: ${rusher.minDist}`);
  assert.ok(t.pressure.minDist <= rusher.minDist + 1e-9);
  assert.ok(t.protection.some((r) => r.id === t.pressure.minDistId), 'the closest defender is one of the rushers listed');
});

test('protection lists exactly the defenders who rushed, with their recorded blockers', () => {
  const p = sim(12345, 'cover3');
  const t = buildTelemetry(p.recording, p.result, p.events);
  const rushers = Object.entries(p.recording.statics.assignments).filter(([, a]) => a.type === 'rush').map(([id]) => id).sort();
  assert.deepEqual(t.protection.map((r) => r.id).sort(), rushers);
  const off = p.recording.statics.players.filter((x) => x.team === 'O').map((x) => x.id);
  for (const r of t.protection) {
    for (const b of r.blockers) assert.ok(off.includes(b), `${b} is on offense`);
    assert.ok(r.minDist > 0);
    assert.ok(r.engagedTime <= r.rushTime + 1e-9);
    assert.ok(['sack', 'hit', 'pressure', 'won_late', 'free', 'blocked'].includes(r.result));
    assert.equal(typeof r.text, 'string');
  }
});

test('reads follow the read_start events and a pulled-down commit is not a throw', () => {
  for (const p of corpus()) {
    const t = buildTelemetry(p.recording, p.result, p.events);
    const starts = p.events.filter((e) => e.type === 'read_start');
    assert.deepEqual(t.reads.map((r) => r.targetId), starts.map((e) => e.target));
    for (const r of t.reads) {
      assert.ok(r.endTick >= r.startTick);
      assert.ok(['throw', 'rejected', 'lane_blocked', 'pulled_down', 'moved_on'].includes(r.outcome));
    }
    const kt = keyTicks(p.recording, p.events);
    if (!p.events.some((e) => e.type === 'throw_release' || e.type === 'throwaway')) {
      assert.equal(kt.commitTick, null);
      assert.equal(kt.throwTick, null);
    }
  }
});

test('receiverSeries mirrors Frame.m and the window threshold is the documented one', () => {
  const p = sim(12345, 'cover3');
  const ids = eligibleIds(p.recording);
  assert.equal(ids.length, 5);
  const s = receiverSeries(p.recording, ids[2], 0, 100);
  assert.equal(s.ticks.length, 101);
  assert.equal(s.sep[60], p.recording.frames[60].m.sep[2]);
  assert.equal(s.win[60], p.recording.frames[60].m.win[2]);
  assert.equal(WINDOW_OPEN_SCORE, 0.6);
  assert.deepEqual(receiverSeries(p.recording, 'QB').ticks, []);
});

test('deterministic, read-only, and safe on empty / light input', () => {
  const p = sim(3, 'cover1');
  const frozen = deepFreeze(JSON.parse(JSON.stringify({ recording: p.recording, result: p.result, events: p.events })));
  const a = buildTelemetry(frozen.recording, frozen.result, frozen.events, { play: p.play });
  const b = buildTelemetry(p.recording, p.result, p.events, { play: p.play });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(buildTelemetry(null, null, []).ok, false);
  // light recording: no frames, events + result only
  const light = { meta: { ...p.recording.meta }, frames: [], events: p.events, result: p.result, statics: p.recording.statics };
  const t = buildTelemetry(light);
  assert.equal(t.ok, true);
  assert.equal(t.outcome, p.result.outcome);
  assert.deepEqual(t.protection, []);
});
