import test from 'node:test';
import assert from 'node:assert/strict';
import { DT, FIELD } from '../../src/core/constants.js';
import { makeRng, rngNext } from '../../src/core/rng.js';
import { defaultPlay, buildPlay } from '../../src/offense/playbuilder.js';
import { createWorld, step, runPlay } from '../../src/sim/engine.js';
import {
  createRecorder, capture, finalize, frameAt, interpolateFrame, serialize, deserialize, frameCount, tickAtTime,
  playerAt, stateName, ballStateName, assignmentsAt, eventsUpTo,
  RECORDING_VERSION, FRAME_FIELDS, FRAME_STRIDE, BALL_STATE_TABLE, METRIC_FIELDS,
} from '../../src/sim/recording.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

function eachNumber(v, fn, path = '') {
  if (typeof v === 'number') fn(v, path);
  else if (Array.isArray(v)) v.forEach((x, i) => eachNumber(x, fn, `${path}[${i}]`));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) eachNumber(v[k], fn, `${path}.${k}`);
}

const SEED = 4242;
const run = (opts) => runPlay(defaultPlay(), { seed: SEED, ...(opts || {}) });

test('the recording is plain JSON and survives a round trip unchanged', () => {
  const { recording } = run();
  const text = serialize(recording);
  assert.equal(typeof text, 'string');
  const back = deserialize(text);
  assert.deepEqual(back, recording);
  assert.equal(serialize(back), text);
  assert.deepEqual(JSON.parse(JSON.stringify(recording)), recording, 'nothing is lost or changed by JSON (no undefined, NaN, typed arrays)');
  assert.equal(deserialize(back), back, 'an already parsed recording is accepted as is');
});

test('meta describes the recording', () => {
  const { recording, world } = run();
  const m = recording.meta;
  assert.equal(m.version, RECORDING_VERSION);
  assert.equal(m.mode, 'full');
  assert.equal(m.seed, SEED);
  assert.equal(m.ticks, world.tick);
  assert.equal(m.snapTick, 0);
  assert.equal(m.dt, DT);
  assert.deepEqual(m.playerIds, world.players.map((p) => p.id));
  assert.equal(m.losX, 45);
  assert.equal(m.ballY, world.ballY);
  assert.equal(m.firstDownX, 55);
  assert.equal(m.stride, FRAME_STRIDE);
  assert.deepEqual(m.fields, [...FRAME_FIELDS]);
  assert.deepEqual(m.ballStates, [...BALL_STATE_TABLE]);
  assert.deepEqual(m.receiverIdx, world.eligible);
  assert.ok(m.states.length >= 5, `interned states: ${m.states}`);
  assert.equal(new Set(m.states).size, m.states.length, 'no duplicate state names');
  assert.ok(m.states.includes('stance') || m.states.includes('route'));
  assert.equal(typeof m.playName, 'string');
  assert.equal(recording.result, world.result);
  assert.equal(recording.events, world.events);
});

test('statics: player cards, field-frame route paths, initial assignments', () => {
  const play = defaultPlay();
  const { recording, world } = runPlay(play, { seed: SEED });
  const s = recording.statics;
  assert.equal(s.players.length, 22);
  assert.deepEqual(Object.keys(s.players[0]).sort(), ['id', 'label', 'name', 'num', 'pos', 'team']);
  assert.deepEqual(s.players.map((p) => p.team), world.players.map((p) => p.team));
  assert.deepEqual(Object.keys(s.routes).sort(), ['H', 'RB', 'X', 'Y', 'Z']);
  const z = play.offense.players.find((p) => p.id === 'Z');
  assert.equal(s.routes.Z.name, 'dig');
  assert.equal(s.routes.Z.points.length, z.route.points.length + 1);
  assert.ok(Math.abs(s.routes.Z.points[0].x - (45 + z.align.dx)) < 1e-3, 'path starts at the alignment spot');
  assert.ok(Math.abs(s.routes.Z.points[1].x - (45 + z.align.dx + z.route.points[0].dx)) < 1e-3);
  assert.equal(Object.keys(s.assignments).length, 11);
  for (const d of play.defense.players) assert.deepEqual(s.assignments[d.id], d.assignment);
  assert.notEqual(s.assignments.MIKE, play.defense.players.find((p) => p.id === 'MIKE').assignment, 'a copy, not the play\'s object');
  assert.deepEqual(s.motions, {});
});

test('frames: layout, 1e-3 rounding, interned state codes, timing', () => {
  const { recording, world } = run();
  const { meta, frames } = recording;
  assert.equal(frames.length, meta.ticks);
  let prevT = -Infinity;
  frames.forEach((f, i) => {
    assert.equal(f.tick, i);
    assert.equal(f.t, Math.round((i - meta.snapTick) * DT * 1000) / 1000);
    assert.ok(f.t > prevT);
    prevT = f.t;
    assert.equal(f.p.length, 22 * FRAME_STRIDE);
    assert.equal(f.ball.length, 5);
    assert.equal(typeof f.phase, 'string');
    for (let k = 0; k < 22; k++) {
      const code = f.p[k * FRAME_STRIDE + 5];
      const eng = f.p[k * FRAME_STRIDE + 6];
      assert.ok(Number.isInteger(code) && code >= 0 && code < meta.states.length);
      assert.ok(Number.isInteger(eng) && eng >= -1 && eng < 22);
    }
    assert.ok(Number.isInteger(f.ball[3]) && f.ball[3] >= 0 && f.ball[3] < meta.ballStates.length);
    assert.deepEqual(Object.keys(f.qb), ['readId', 'lookX', 'lookY', 'cone', 'pressure', 'pocketTime']);
  });
  eachNumber(frames, (v, path) => {
    assert.ok(Number.isFinite(v), `${path} is finite`);
    assert.ok(Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6, `${path} = ${v} is rounded to 1e-3`);
    assert.ok(!Object.is(v, -0), `${path} is not -0`);
  });
  // the last frame is the final world state
  const last = frames[frames.length - 1];
  world.players.forEach((p, i) => {
    const d = playerAt(recording, last, i, {});
    assert.ok(Math.abs(d.x - p.x) <= 0.0005 + 1e-9);
    assert.ok(Math.abs(d.y - p.y) <= 0.0005 + 1e-9);
    assert.equal(d.state, p.state);
    assert.equal(d.id, p.id);
    assert.equal(d.engagedWith, p.engagedWith);
  });
  assert.equal(ballStateName(recording, last.ball[3]), 'dead');
  assert.equal(stateName(recording, 9999), 'unknown');
  // the QB read is one of the progression targets
  const ids = new Set(defaultPlay().offense.qb.progression.map((r) => r.targetId));
  for (const f of frames) assert.ok(f.qb.readId === null || ids.has(f.qb.readId));
  assert.ok(frames.every((f) => Math.abs(f.qb.cone - (32 * Math.PI) / 180) < 1e-3));
});

test('frames follow the simulation tick by tick (capture is the end-of-step state)', () => {
  const w = createWorld(defaultPlay(), { seed: SEED });
  const z = w.byId.Z;
  for (let i = 0; i < 150 && w.phase !== 'dead'; i++) {
    step(w);
    const f = w.recorder.frames[w.recorder.frames.length - 1];
    assert.equal(f.tick, w.tick - 1);
    assert.equal(f.phase, w.phase);
    assert.ok(Math.abs(f.p[z * FRAME_STRIDE] - w.players[z].x) <= 0.00051);
    assert.ok(Math.abs(f.ball[0] - w.ball.x) <= 0.00051);
    assert.ok(Math.abs(f.ball[2] - w.ball.z) <= 0.00051);
  }
  const partial = finalize(w);
  assert.equal(partial.frames.length, w.tick, 'a partial recording of a play in progress is valid');
  assert.equal(partial.meta.ticks, w.tick);
});

test('metrics slot m: per-receiver separation / window, rusher distances, QB pressure', () => {
  const { recording, world } = run();
  const nR = recording.meta.receiverIdx.length;
  assert.deepEqual(Object.keys(METRIC_FIELDS), ['sep', 'nd', 'lane', 'win', 'rush', 'qp']);
  let sawWindow = false;
  let sawSep = false;
  for (const f of recording.frames) {
    assert.ok(f.m, 'every frame carries metrics');
    assert.deepEqual(Object.keys(f.m), ['sep', 'nd', 'lane', 'win', 'rush', 'qp']);
    for (const k of ['sep', 'nd', 'lane', 'win']) assert.equal(f.m[k].length, nR);
    assert.equal(f.m.rush.length, 11);
    assert.ok(f.m.qp >= 0 && f.m.qp <= 1);
    for (let j = 0; j < nR; j++) {
      assert.ok(f.m.lane[j] === 0 || f.m.lane[j] === 1);
      assert.ok(f.m.win[j] >= 0 && f.m.win[j] <= 1);
      assert.ok(f.m.nd[j] === -1 || (f.m.nd[j] >= 11 && f.m.nd[j] < 22));
      if (f.m.win[j] > 0) sawWindow = true;
      if (f.m.sep[j] > 0) sawSep = true;
    }
  }
  assert.ok(sawWindow && sawSep);
  // Separation is the true distance to the nearest defender at that tick.
  const f = recording.frames[60];
  recording.meta.receiverIdx.forEach((idx, j) => {
    let best = Infinity;
    for (let d = 11; d < 22; d++) {
      best = Math.min(best, Math.hypot(f.p[d * 7] - f.p[idx * 7], f.p[d * 7 + 1] - f.p[idx * 7 + 1]));
    }
    assert.ok(Math.abs(best - f.m.sep[j]) < 0.5, `receiver ${idx}: ${best.toFixed(2)} vs ${f.m.sep[j]}`);
  });
  // Rushers have a distance, coverage players -1.
  world.players.slice(11).forEach((p, k) => {
    const rushing = p.assignment.type === 'rush';
    const v = recording.frames[30].m.rush[k];
    if (rushing) assert.ok(v > 0 && v < 15, `${p.id} rush distance ${v}`);
    else assert.equal(v, -1, `${p.id} is not rushing`);
  });
});

test('frameAt clamps and rounds; tickAtTime converts seconds since the snap', () => {
  const { recording } = run();
  const n = frameCount(recording);
  assert.equal(frameAt(recording, 0), recording.frames[0]);
  assert.equal(frameAt(recording, 10), recording.frames[10]);
  assert.equal(frameAt(recording, 10.4), recording.frames[10]);
  assert.equal(frameAt(recording, 10.6), recording.frames[11]);
  assert.equal(frameAt(recording, -50), recording.frames[0]);
  assert.equal(frameAt(recording, 1e9), recording.frames[n - 1]);
  assert.equal(frameAt(recording, NaN), recording.frames[0]);
  assert.equal(tickAtTime(recording, 1), 60);
  assert.equal(frameAt({ meta: recording.meta, frames: [] }, 3), null);
  assert.equal(interpolateFrame({ meta: recording.meta, frames: [] }, 3, {}), null);
  assert.equal(frameCount(null), 0);
});

test('interpolateFrame: exact at integer ticks, linear in between, clamped at the ends', () => {
  const { recording } = run();
  const n = frameCount(recording);
  const out = {};
  for (const i of [0, 1, 57, n - 1]) {
    const f = interpolateFrame(recording, i, out);
    assert.equal(f, out);
    assert.deepEqual(f.p, recording.frames[i].p);
    assert.deepEqual(f.ball, recording.frames[i].ball);
    assert.deepEqual(f.qb, recording.frames[i].qb);
    assert.equal(f.phase, recording.frames[i].phase);
    assert.equal(f.t, recording.frames[i].t);
    assert.equal(f.index, i);
    assert.equal(f.alpha, 0);
  }
  const a = recording.frames[80];
  const b = recording.frames[81];
  const mid = interpolateFrame(recording, 80.25, {});
  for (let k = 0; k < a.p.length; k += FRAME_STRIDE) {
    for (let j = 0; j < 4; j++) assert.ok(Math.abs(mid.p[k + j] - (a.p[k + j] + (b.p[k + j] - a.p[k + j]) * 0.25)) < 1e-9);
    assert.equal(mid.p[k + 5], a.p[k + 5], 'state code from the earlier frame');
    assert.equal(mid.p[k + 6], a.p[k + 6]);
  }
  assert.ok(Math.abs(mid.t - (a.t + 0.25 * DT)) < 1e-3);
  assert.equal(mid.tick, 80.25);
  assert.equal(mid.phase, a.phase);
  assert.equal(mid.m, a.m);
  assert.deepEqual(interpolateFrame(recording, -3, {}).p, recording.frames[0].p);
  assert.deepEqual(interpolateFrame(recording, n + 40, {}).p, recording.frames[n - 1].p);
  assert.deepEqual(interpolateFrame(recording, NaN, {}).p, recording.frames[0].p);
  assert.deepEqual(interpolateFrame(recording, 12.5).p.length, 154, 'works without an out object');
});

test('interpolateFrame turns headings the short way round', () => {
  const meta = { stride: FRAME_STRIDE, states: ['a'], ballStates: [...BALL_STATE_TABLE], playerIds: ['P'], snapTick: 0, dt: DT };
  const qb = { readId: null, lookX: 0, lookY: 0, cone: 0.5, pressure: 0, pocketTime: 0 };
  const rec = {
    meta,
    frames: [
      { t: 0, tick: 0, phase: 'live', p: [0, 0, 0, 0, 3.1, 0, -1], ball: [0, 0, 0, 2, 0], qb },
      { t: 0.017, tick: 1, phase: 'live', p: [1, 2, 0, 0, -3.1, 0, -1], ball: [1, 1, 1, 2, 0], qb },
    ],
  };
  const f = interpolateFrame(rec, 0.5, {});
  assert.ok(Math.abs(Math.abs(f.p[4]) - Math.PI) < 0.05, `heading ${f.p[4]} passes through pi, not through 0`);
  assert.equal(f.p[0], 0.5);
  assert.equal(f.p[1], 1);
  assert.deepEqual(f.ball, [0.5, 0.5, 0.5, 2, 0]);
});

test('replay helpers never mutate the recording (deep-frozen, scrubbed at random)', () => {
  const { recording } = run();
  const before = serialize(recording);
  deepFreeze(recording);
  const n = frameCount(recording);
  const rng = makeRng(99);
  const out = {};
  let t = 0;
  for (let i = 0; i < 3000; i++) {
    const r = rngNext(rng);
    // jump anywhere, nudge forward / back at odd playback speeds, run off both ends
    if (r < 0.3) t = rngNext(rng) * (n + 20) - 10;
    else if (r < 0.65) t += rngNext(rng) * 4;
    else t -= rngNext(rng) * 4;
    const f = interpolateFrame(recording, t, out);
    assert.ok(f.p.length === 154 && Number.isFinite(f.p[0]) && Number.isFinite(f.ball[2]));
    const exact = frameAt(recording, t);
    assert.ok(Object.isFrozen(exact));
    playerAt(recording, exact, Math.floor(rngNext(rng) * 22), {});
    if (i % 200 === 0) {
      assignmentsAt(recording, t);
      eventsUpTo(recording, t);
    }
  }
  assert.equal(serialize(recording), before, 'byte-identical after 3000 scrubs');
  assert.equal(recording.result.outcome, JSON.parse(before).result.outcome);
  // and an out object that happens to be frozen is replaced, not written through
  const frozenOut = deepFreeze(interpolateFrame(recording, 5.5, {}));
  assert.doesNotThrow(() => interpolateFrame(recording, 6.5, { p: frozenOut.p, ball: frozenOut.ball, qb: frozenOut.qb }));
});

test('scrubbing a recording does not change a replayed simulation (replay is pure playback)', () => {
  const play = defaultPlay();
  const first = runPlay(play, { seed: 31 });
  const text = serialize(first.recording);
  for (let t = 0; t < first.recording.frames.length; t += 0.37) interpolateFrame(first.recording, t, {});
  const second = runPlay(play, { seed: 31 });
  assert.equal(serialize(second.recording), text);
});

test('light mode stores no frames but keeps events, result and statics', () => {
  const full = run();
  const light = run({ record: 'light' });
  assert.equal(light.recording.frames.length, 0);
  assert.equal(light.recording.meta.mode, 'light');
  assert.equal(light.recording.meta.ticks, full.recording.meta.ticks);
  assert.deepEqual(light.recording.events, full.recording.events);
  assert.deepEqual(light.recording.result, full.recording.result);
  assert.deepEqual(light.recording.statics, full.recording.statics);
  assert.deepEqual(deserialize(serialize(light.recording)), light.recording);
  assert.equal(run({ record: false }).recording, null);
  assert.equal(finalize({ recorder: null }), null);
});

test('assignment changes are tracked by identity and replayed by assignmentsAt', () => {
  const w = createWorld(defaultPlay(), { seed: 8 });
  const mike = w.players[w.byId.MIKE];
  const original = mike.assignment;
  for (let i = 0; i < 40; i++) step(w);
  assert.ok(w.recorder.frames.every((f) => f.asg === undefined), 'no changes yet');
  mike.assignment = { type: 'man', targetId: 'Y', technique: 'trail', leverage: 'inside', cushion: 1 };
  step(w); // captured in frame 40
  for (let i = 0; i < 10; i++) step(w);
  mike.assignment = { type: 'zone', zone: 'custom', landmark: { dx: 12, dy: 0 }, width: 8, depth: 8 };
  step(w); // frame 51
  for (let i = 0; i < 5; i++) step(w);
  const rec = finalize(w);
  const changed = rec.frames.filter((f) => f.asg).map((f) => f.tick);
  assert.deepEqual(changed, [40, 51]);
  assert.deepEqual(Object.keys(rec.frames[40].asg), ['MIKE']);
  assert.equal(rec.frames[40].asg.MIKE.type, 'man');
  assert.notEqual(rec.frames[40].asg.MIKE, mike.assignment);
  assert.deepEqual(assignmentsAt(rec, 39).MIKE, original);
  assert.equal(assignmentsAt(rec, 40).MIKE.targetId, 'Y');
  assert.equal(assignmentsAt(rec, 50.9).MIKE.type, 'man');
  assert.equal(assignmentsAt(rec, 51).MIKE.type, 'zone');
  assert.equal(assignmentsAt(rec, 1e6).MIKE.type, 'zone');
  assert.deepEqual(assignmentsAt(rec, 1e6).FS, rec.statics.assignments.FS);
  assert.equal(Object.keys(assignmentsAt(rec, -5)).length, 11);
});

test('eventsUpTo returns the log as of a tick', () => {
  const { recording } = run();
  assert.deepEqual(eventsUpTo(recording, -1), []);
  assert.equal(eventsUpTo(recording, 0)[0].type, 'snap');
  assert.deepEqual(eventsUpTo(recording, 1e9), recording.events);
  const half = eventsUpTo(recording, 90);
  assert.ok(half.length > 0 && half.length < recording.events.length);
  assert.ok(half.every((e) => e.tick <= 90));
});

test('pre-snap motion: negative frame times, motion path in the statics', () => {
  const { recording, world } = runPlay(buildPlay({ motion: { playerId: 'H', type: 'jet' } }), { seed: 6 });
  assert.equal(recording.meta.snapTick, world.snapTick);
  assert.ok(recording.frames[0].t < 0);
  assert.equal(recording.frames[0].phase, 'presnap');
  assert.equal(recording.frames[world.snapTick].t, 0);
  assert.equal(recording.frames[world.snapTick].phase, 'live');
  assert.ok(recording.statics.motions.H.points.length >= 2);
  assert.ok(recording.meta.states.includes('motion'));
  assert.equal(tickAtTime(recording, 0), world.snapTick);
  for (const p of recording.statics.motions.H.points) assert.ok(p.x < world.losX && p.y > 0 && p.y < FIELD.WIDTH);
});

test('createRecorder / capture work on any world, and ignore light mode', () => {
  const w = createWorld(defaultPlay(), { seed: 1, record: false });
  capture(w); // no recorder: no-op
  w.recorder = createRecorder(w, 'light');
  capture(w);
  assert.equal(w.recorder.frames.length, 0);
  w.recorder = createRecorder(w, 'anything-else');
  assert.equal(w.recorder.mode, 'full');
  capture(w);
  assert.equal(w.recorder.frames.length, 1);
  assert.equal(w.recorder.frames[0].phase, 'presnap');
  assert.equal(stateName(finalize(w), w.recorder.frames[0].p[5]), 'stance');
});

test('deserialize rejects what it cannot play back', () => {
  const { recording } = run();
  assert.throws(() => deserialize('{"a":1}'), /not a recording/);
  assert.throws(() => deserialize('nonsense'), SyntaxError);
  const wrongVersion = JSON.parse(serialize(recording));
  wrongVersion.meta.version = 99;
  assert.throws(() => deserialize(wrongVersion), /unsupported recording version/);
  const short = JSON.parse(serialize(recording));
  short.frames[3].p.pop();
  assert.throws(() => deserialize(short), /frame 3 is malformed/);
  const noStride = JSON.parse(serialize(recording));
  delete noStride.meta.states;
  assert.throws(() => deserialize(noStride), /incomplete/);
  const lenient = JSON.parse(serialize(recording));
  delete lenient.events;
  delete lenient.result;
  const ok = deserialize(lenient);
  assert.deepEqual(ok.events, []);
  assert.equal(ok.result, null);
});
