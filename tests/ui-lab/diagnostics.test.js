// Developer diagnostics model: everything is read from a finished recording / event list, or from a fresh world.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clonePlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';
import { playerAt, frameAt } from '../../src/sim/recording.js';
import { deepFreeze } from '../../src/ui/store.js';
import {
  hashString, recordingHash, describeAssignment, describeOffenseJob, playerRows, designPlayerRows, stateTransitions,
  transitionsUpTo, qbEvaluations, candidateScoresAt, perceptionDelays,
} from '../../src/analysis/labDiagnostics.js';
import { setParam } from '../../src/analysis/labParams.js';
import { basePlay } from './helpers.js';

const play = basePlay();
const run = runPlay(clonePlay(play), { seed: 12345, record: true });
const rec = deepFreeze(run.recording); // the store freezes recordings: the diagnostics must cope

test('fingerprints: stable, sensitive, eight hex digits', () => {
  assert.equal(hashString(''), '811c9dc5');
  assert.equal(hashString('a'), 'e40c292c');
  assert.match(recordingHash(rec), /^[0-9a-f]{8}$/);
  const again = runPlay(clonePlay(play), { seed: 12345, record: true }).recording;
  assert.equal(recordingHash(again), recordingHash(rec));
  assert.notEqual(recordingHash(runPlay(clonePlay(play), { seed: 12346, record: true }).recording), recordingHash(rec));
});

test('assignments and jobs read as plain English', () => {
  assert.equal(describeAssignment({ type: 'zone', zone: 'deep_third_L' }), 'Zone: deep third L');
  assert.equal(describeAssignment({ type: 'man', targetId: 'Z', technique: 'off', leverage: 'outside' }), 'Man on Z (off, outside)');
  assert.equal(describeAssignment({ type: 'rush', lane: 'edge_R', contain: true }), 'Rush edge R (contain)');
  assert.equal(describeAssignment({ type: 'blitz', lane: 'A_L', sim: true }), 'Simulated pressure A L');
  assert.equal(describeAssignment({ type: 'match', rule: 'q_corner', side: 'L' }), 'Match: q corner L');
  assert.equal(describeAssignment(null), 'None');
  assert.equal(describeOffenseJob({ role: 'route', route: { name: 'dig' } }), 'Route: dig');
  assert.equal(describeOffenseJob({ role: 'block', block: { rule: 'man', targetId: 'LE' } }), 'Block LE');
  assert.equal(describeOffenseJob({ role: 'qb', pos: 'QB' }), 'Quarterback');
});

test('playerRows: 22 rows that agree with the recorded frame at that tick', () => {
  const tick = 100;
  const rows = playerRows(rec, tick, play);
  assert.equal(rows.length, 22);
  const frame = frameAt(rec, tick);
  for (const r of rows) {
    const p = playerAt(rec, frame, r.idx, {});
    assert.equal(r.id, p.id);
    assert.equal(r.state, p.state);
    assert.ok(Math.abs(r.speed - Math.hypot(p.vx, p.vy)) < 0.06);
    assert.ok(typeof r.job === 'string' && r.job.length > 0, `${r.id} has a job`);
    if (p.engagedWith >= 0) assert.equal(r.engagedWith, rec.meta.playerIds[p.engagedWith]);
  }
  assert.equal(rows[0].job, 'Quarterback');
  assert.match(rows.find((r) => r.id === 'Z').job, /^Route: /);
  assert.match(rows.find((r) => r.id === 'FS').job, /^Zone: /);
  assert.ok(rows.some((r) => r.state === 'engaged' && r.engagedWith), 'somebody is engaged at 1.67 s');
  assert.equal(playerRows({ frames: [], statics: { players: [] }, meta: {} }, 0, play).length, 0);
});

test('designPlayerRows: the line-up before any simulation', () => {
  const rows = designPlayerRows(play);
  assert.equal(rows.length, 22);
  assert.ok(rows.every((r) => r.state === 'stance' && r.speed === 0));
  assert.equal(rows.filter((r) => r.team === 'D').length, 11);
});

test('stateTransitions: replaying them reproduces every recorded state', () => {
  const tr = stateTransitions(rec);
  assert.ok(tr.length > 30, `only ${tr.length} transitions`);
  const stride = rec.meta.stride;
  const state = rec.statics.players.map((_, i) => rec.meta.states[rec.frames[0].p[i * stride + 5]]);
  let k = 0;
  for (let f = 1; f < rec.frames.length; f++) {
    while (k < tr.length && tr[k].tick === f) {
      assert.equal(tr[k].from, state[tr[k].idx], `transition ${k} starts from the state the player was in`);
      assert.notEqual(tr[k].from, tr[k].to);
      state[tr[k].idx] = tr[k].to;
      k++;
    }
    for (let i = 0; i < state.length; i++) assert.equal(state[i], rec.meta.states[rec.frames[f].p[i * stride + 5]]);
  }
  assert.equal(k, tr.length);
  for (let i = 1; i < tr.length; i++) assert.ok(tr[i].tick >= tr[i - 1].tick, 'in time order');
  assert.equal(transitionsUpTo(tr, -1), 0);
  assert.equal(transitionsUpTo(tr, 1e9), tr.length);
  const mid = tr[Math.floor(tr.length / 2)].tick;
  assert.equal(transitionsUpTo(tr, mid), tr.filter((t) => t.tick <= mid).length);
});

test('qbEvaluations: the engine\'s own numbers, one row per scored decision', () => {
  const evals = qbEvaluations(run.events);
  assert.ok(evals.length >= 2);
  for (const e of evals) {
    const src = run.events.find((x) => x.tick === e.tick && x.type === e.type && x.target === e.target);
    assert.ok(src, 'comes from a real event');
    assert.equal(e.score, src.data.score);
    assert.equal(e.compProb, src.data.compProb);
    assert.equal(e.intRisk, src.data.intRisk);
    assert.ok(e.verdict.length > 0);
  }
  const commit = evals.filter((e) => e.type === 'throw_commit');
  if (run.result.targetId && commit.length) assert.equal(commit[commit.length - 1].target, run.result.targetId);
  assert.deepEqual(qbEvaluations([]), []);
  assert.deepEqual(qbEvaluations(null), []);
});

test('candidateScoresAt: one row per eligible receiver from the frame metrics', () => {
  const c = candidateScoresAt(rec, 100);
  const frame = frameAt(rec, 100);
  assert.equal(c.rows.length, rec.meta.receiverIdx.length);
  assert.equal(c.readId, frame.qb.readId);
  c.rows.forEach((r, k) => {
    assert.equal(r.id, rec.meta.playerIds[rec.meta.receiverIdx[k]]);
    assert.equal(r.windowScore, frame.m.win[k]);
    assert.equal(r.laneBlocked, !!frame.m.lane[k]);
    assert.equal(r.isRead, r.id === frame.qb.readId);
  });
  assert.equal(candidateScoresAt({ frames: [], meta: {} }, 0), null);
});

test('perceptionDelays: the engine\'s delays for this play and seed, and they follow the Coaching Lab scale', () => {
  const a = perceptionDelays(play, 12345);
  assert.equal(a.length, 22);
  for (const r of a) {
    assert.ok(r.reactionMs > 80 && r.reactionMs < 900, `${r.id} reaction ${r.reactionMs} ms`);
    assert.ok(Math.abs(r.reactionTicks - (r.reactionMs / 1000) * 60) <= 0.6, `${r.id}: ${r.reactionTicks} ticks for ${r.reactionMs} ms`);
    assert.ok(r.varianceMul > 0.5 && r.varianceMul < 2);
  }
  assert.ok(a[0].readMs > 0, 'the quarterback has a read time');
  assert.ok(a.filter((r) => r.team === 'D').every((r) => r.routeRecogMs > 0));
  assert.deepEqual(perceptionDelays(play, 12345), a, 'deterministic');
  assert.notDeepEqual(perceptionDelays(play, 999).map((r) => r.reactionMs), a.map((r) => r.reactionMs), 'per-play variance follows the seed');
  const slow = clonePlay(play);
  setParam(slow, 'reactionTimeScale', 2);
  const b = perceptionDelays(slow, 12345);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(b[i].reactionMs - 2 * a[i].reactionMs) <= 2, `${a[i].id}: reaction doubles`);
});
