import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReceiverReports, buildReceiverReport, chartSeries, reasonPhrases, WINDOW_OPEN_PCT } from '../../src/analysis/receiverReport.js';
import { eligibleIds, WINDOW_OPEN_SCORE, SEPARATED_YD } from '../../src/analysis/telemetry.js';
import { sim, corpus, findPlay, deepFreeze } from './helpers.js';

test('one report per eligible receiver, targeted or not', () => {
  for (const p of corpus()) {
    const rr = buildReceiverReports(p.recording, p.result, p.events);
    assert.equal(rr.ok, true);
    assert.deepEqual(rr.receivers.map((r) => r.id), eligibleIds(p.recording));
    const targeted = rr.receivers.filter((r) => r.targeted).map((r) => r.id);
    assert.deepEqual(targeted, p.result.targetId ? [p.result.targetId] : []);
    for (const r of rr.receivers) {
      assert.equal(typeof r.verdict.text, 'string');
      assert.ok(r.verdict.text.length > 20);
      assert.ok(!/undefined|NaN|\[object/.test(r.verdict.text), r.verdict.text);
      assert.equal(r.verdict.thrown, r.targeted);
      assert.equal(r.series.ticks.length, p.recording.frames.length - p.recording.meta.snapTick);
    }
  }
});

test('separation numbers are the recorded metric at the stated ticks', () => {
  const p = findPlay((x) => x.result.outcome === 'complete', 'a completion');
  const rr = buildReceiverReports(p.recording, p.result, p.events);
  const j = eligibleIds(p.recording).indexOf(p.result.targetId);
  const r = rr.receivers[j];
  const kt = rr.ticks;
  const r2 = (v) => Math.round(v * 100) / 100;
  assert.equal(r.separation.atRelease, r2(p.recording.frames[kt.throwTick].m.sep[j]));
  assert.equal(r.separation.atArrival, r2(p.recording.frames[kt.arrivalTick].m.sep[j]));
  assert.equal(r.separation.max, r2(p.recording.frames[r.separation.maxTick].m.sep[j]));
  assert.ok(r.separation.maxTick >= r.release.tick && r.separation.maxTick <= kt.throwTick, 'max is measured between release off the line and the throw');
  for (let t = r.release.tick; t <= kt.throwTick; t++) assert.ok(p.recording.frames[t].m.sep[j] <= r.separation.max + 0.006);
  assert.ok(r.separation.avg > 0 && r.separation.avg <= r.separation.max);
  if (r.mainBreak) assert.equal(r.separation.atBreak, r2(p.recording.frames[r.mainBreak.tick].m.sep[j]));
  assert.equal(r.routeEndTick, kt.arrivalTick);
  assert.ok(r.distance > 0);
  assert.equal(r.nearest.tick, kt.throwTick);
  assert.equal(r.nearest.id, p.recording.meta.playerIds[p.recording.frames[kt.throwTick].m.nd[j]]);
  assert.ok(r.nearest.assignment.length > 0);
});

test('open windows: every tick inside is open by the documented rule, every tick outside is not', () => {
  let checked = 0;
  for (const p of corpus().slice(0, 16)) {
    const rr = buildReceiverReports(p.recording, p.result, p.events);
    rr.receivers.forEach((r, j) => {
      const inWin = new Set();
      for (const iv of r.window.intervals) for (let t = iv.tick0; t <= iv.tick1; t++) inWin.add(t);
      const live = r.release.tick === null ? Infinity : r.release.tick;
      for (let t = p.recording.meta.snapTick; t <= rr.ticks.qbEndTick; t++) {
        const m = p.recording.frames[t].m;
        const open = t >= live && m.win[j] >= WINDOW_OPEN_SCORE && !m.lane[j];
        assert.equal(inWin.has(t), open, `${r.id} tick ${t}`);
        checked++;
      }
      const ticksOpen = inWin.size;
      assert.ok(Math.abs(r.window.timeOpen - ticksOpen / 60) < 0.011);
      if (r.window.intervals.length) {
        assert.equal(r.window.earliest.tick, r.window.intervals[0].tick0);
        assert.equal(r.window.latest.tick, r.window.intervals[r.window.intervals.length - 1].tick1);
      } else assert.equal(r.window.earliest, null);
      assert.ok(r.window.seenOpen <= r.window.timeOpen + 1e-9);
      // unseen parts lie inside open windows and outside the quarterback's looks
      for (const u of r.window.unseenIntervals) {
        for (let t = u.tick0; t <= u.tick1; t++) {
          assert.ok(inWin.has(t));
          assert.notEqual(p.recording.frames[t].qb.readId, r.id);
        }
      }
    });
  }
  assert.ok(checked > 5000);
  assert.equal(SEPARATED_YD, 2);
});

test('looks are the ticks the quarterback\'s read id was on the receiver', () => {
  const p = sim(12345, 'cover3');
  const rr = buildReceiverReports(p.recording, p.result, p.events);
  for (const r of rr.receivers) {
    const looked = new Set();
    for (const lk of r.looks) for (let t = lk.tick0; t <= lk.tick1; t++) looked.add(t);
    for (let t = 0; t <= rr.ticks.qbEndTick; t++) assert.equal(looked.has(t), p.recording.frames[t].qb.readId === r.id, `${r.id} ${t}`);
    assert.ok(Math.abs(r.lookTime - looked.size / 60) < 0.011);
  }
});

test('verdicts quote the decision log: target, rejected read, never-read receiver', () => {
  const p = findPlay((x) => x.result.outcome === 'complete' && x.events.some((e) => e.type === 'read_reject' && e.target !== x.result.targetId), 'completion after a rejected read');
  const rr = buildReceiverReports(p.recording, p.result, p.events);
  const target = rr.receivers.find((r) => r.targeted);
  const commit = p.events.filter((e) => e.type === 'throw_commit').pop();
  assert.equal(target.verdict.tick, commit.tick);
  assert.match(target.verdict.text, /^Thrown to at /);
  const rej = p.events.filter((e) => (e.type === 'read_reject' || e.type === 'lane_blocked') && e.target !== p.result.targetId).pop();
  const other = rr.receivers.find((r) => r.id === rej.target);
  const lastRej = p.events.filter((e) => (e.type === 'read_reject' || e.type === 'lane_blocked') && e.target === other.id).pop();
  assert.equal(other.verdict.tick, lastRej.tick);
  assert.ok(other.verdict.text.includes(lastRej.text), 'the engine\'s own sentence is quoted');
  assert.deepEqual(other.verdict.reasons, lastRej.data.reasons);
  // projected catch location comes from the quarterback's last evaluation of him
  assert.equal(other.projectedCatch.x, lastRej.data.catchX);
  assert.equal(other.projectedCatch.depth, Math.round((lastRej.data.catchX - p.recording.meta.losX) * 10) / 10);
});

test('reasonPhrases turns codes into English and passes unknown codes through', () => {
  assert.deepEqual(reasonPhrases(['lane_blocked', 'brand_new_code']), ['a defender was in the throwing lane', 'brand new code']);
  assert.deepEqual(reasonPhrases(null), []);
});

test('chartSeries: ascending x, separation for the whole play, window only while the quarterback holds the ball', () => {
  const p = findPlay((x) => x.result.outcome === 'complete', 'a completion');
  const rr = buildReceiverReports(p.recording, p.result, p.events);
  const r = rr.receivers[0];
  const c = chartSeries(r);
  assert.equal(c.separation.length, c.ticks.length);
  for (let i = 1; i < c.separation.length; i++) assert.ok(c.separation[i].x > c.separation[i - 1].x);
  assert.equal(c.ticks[c.ticks.length - 1], p.recording.frames.length - 1);
  c.window.forEach((pt, i) => {
    if (c.ticks[i] <= rr.ticks.throwTick) {
      assert.equal(pt.y, Math.round(p.recording.frames[c.ticks[i]].m.win[0] * 100));
    } else assert.equal(pt.y, null);
  });
  assert.equal(WINDOW_OPEN_PCT, 60);
  assert.equal(chartSeries(r, { every: 1 }).ticks.length, r.series.ticks.length);
  assert.deepEqual(chartSeries(null).separation, []);
});

test('deterministic, read-only, unknown ids and empty input', () => {
  const p = sim(4, 'tampa2');
  const frozen = deepFreeze(JSON.parse(JSON.stringify({ recording: p.recording, result: p.result, events: p.events })));
  assert.equal(JSON.stringify(buildReceiverReports(frozen.recording, frozen.result, frozen.events)), JSON.stringify(buildReceiverReports(p.recording, p.result, p.events)));
  assert.equal(buildReceiverReport(p.recording, p.result, p.events, 'QB'), null);
  assert.equal(buildReceiverReport(p.recording, p.result, p.events, 'CB1'), null);
  assert.equal(buildReceiverReports(null, null, []).ok, false);
});
