// SIMULATION INTEGRITY RULE 10 (SPEC section 16):
//   "Replay scrubbing must never change the recorded result."
//
// Replay is pure playback of a finished Recording. The test takes real recordings, fingerprints them
// (JSON.stringify + hash), and then abuses every public playback helper the UI uses for scrubbing - frameAt,
// interpolateFrame (smooth playback at any speed, forwards and backwards), playerAt, assignmentsAt, eventsUpTo,
// tickAtTime, with in-range, fractional, out-of-range and nonsensical positions - 500+ times in random order.
//   (1) On a DEEP-FROZEN recording: any helper that tried to write into the recording would throw (ES modules are
//       strict mode), so merely finishing proves nothing was written; the fingerprint is compared anyway.
//   (2) On an UNFROZEN recording: the fingerprint before and after must match (catches writes that a freeze would
//       turn into exceptions someone might swallow).
//   (3) Scrubbing is a pure function of (recording, position): the same position always shows the same picture, no
//       matter what was looked at before; integer positions show exactly the stored frame.
//   (4) Scrubbing does not touch the simulator: re-running the play afterwards yields the identical recording, and a
//       recording that went through serialize -> deserialize replays identically.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  frameAt, interpolateFrame, playerAt, assignmentsAt, eventsUpTo, tickAtTime, frameCount, stateName, ballStateName,
  serialize, deserialize,
} from '../../src/sim/recording.js';
import { defaultPlay, buildPlay, runPlay, deepFreeze, fnv1a, testRng } from './helpers.js';

const PLAYS = [
  ['demo vs cover 3', defaultPlay(), 1010],
  ['demo vs quarters match (assignments change during the play)', defaultPlay({ defense: { coverageId: 'quarters_match' } }), 1011],
  ['mesh vs cover 0 blitz', buildPlay({ formationId: 'gun_bunch_r', conceptId: 'mesh', defense: { personnel: 'nickel', coverageId: 'cover0_blitz' } }), 1012],
];

function fingerprint(rec) {
  const s = JSON.stringify(rec);
  return `${s.length}:${fnv1a(s)}`;
}

/** One random scrub action; returns a JSON-able digest of what the viewer would show. */
function scrub(rec, rnd, scratch) {
  const n = frameCount(rec);
  const kind = Math.floor(rnd() * 8);
  // positions: mostly inside the play, sometimes fractional, sometimes far outside or nonsense
  const pick = () => {
    const r = rnd();
    if (r < 0.05) return -50 * rnd();
    if (r < 0.1) return n + 500 * rnd();
    if (r < 0.12) return NaN;
    if (r < 0.14) return Infinity;
    return rnd() * (n - 1);
  };
  const pos = pick();
  switch (kind) {
    case 0: {
      const f = frameAt(rec, pos);
      return ['frameAt', f.tick, f.phase, f.p[0], f.ball[0]];
    }
    case 1: {
      // fresh output object
      const f = interpolateFrame(rec, pos);
      return ['interp', f.tick, f.index, f.alpha, f.p[0], f.p[1], f.ball[2], f.qb.lookX];
    }
    case 2: {
      // reused scratch object (how the renderer calls it every animation frame)
      const f = interpolateFrame(rec, pos, scratch);
      return ['interp-reuse', f.tick, f.p[7], f.p[8], f.ball[0], f.qb.pressure];
    }
    case 3: {
      const f = frameAt(rec, pos);
      const idx = Math.floor(rnd() * 22);
      const p = playerAt(rec, f, idx, {});
      return ['playerAt', p.id, p.x, p.y, p.state, p.engagedWith];
    }
    case 4: {
      const a = assignmentsAt(rec, pos);
      return ['assignmentsAt', Object.keys(a).length, a.MIKE ? a.MIKE.type : null];
    }
    case 5: {
      const ev = eventsUpTo(rec, pos);
      return ['eventsUpTo', ev.length, ev.length ? ev[ev.length - 1].type : null];
    }
    case 6: {
      const tk = tickAtTime(rec, rnd() * 6 - 0.5);
      const f = interpolateFrame(rec, tk, scratch);
      return ['tickAtTime', tk, f.t, f.phase];
    }
    default: {
      const f = frameAt(rec, pos);
      return ['names', stateName(rec, f.p[5]), ballStateName(rec, f.ball[3]), stateName(rec, 9999)];
    }
  }
}

test('rule 10: 600 random scrubs on a deep-frozen recording neither throw nor change a byte', () => {
  for (const [label, play, seed] of PLAYS) {
    const run = runPlay(play, { seed, record: true });
    const rec = run.recording;
    assert.ok(frameCount(rec) > 60, `${label}: recording too short to scrub`);
    const before = fingerprint(rec);
    const resultBefore = JSON.stringify(rec.result);
    deepFreeze(rec);
    const rnd = testRng(seed);
    const scratch = {};
    for (let i = 0; i < 600; i++) {
      assert.doesNotThrow(() => scrub(rec, rnd, scratch), `${label}: scrub #${i} tried to write into the (frozen) recording`);
    }
    assert.equal(fingerprint(rec), before, `${label}: the recording changed while scrubbing`);
    assert.equal(JSON.stringify(rec.result), resultBefore, `${label}: the recorded result changed while scrubbing`);
  }
});

test('rule 10: the same holds on an unfrozen recording (no silent writes), and the result object is untouched', () => {
  for (const [label, play, seed] of PLAYS) {
    const run = runPlay(play, { seed, record: true });
    const rec = run.recording;
    const before = fingerprint(rec);
    const resultBefore = JSON.stringify(run.result);
    const eventsBefore = JSON.stringify(run.events);
    const rnd = testRng(seed + 1);
    const scratch = {};
    for (let i = 0; i < 500; i++) scrub(rec, rnd, scratch);
    // forward and backward sweeps at 0.1x .. 4x playback speed, reusing one output frame like the renderer does
    for (const speed of [0.1, 0.25, 1, 4, -1, -4, -0.25]) {
      const n = frameCount(rec);
      let pos = speed > 0 ? 0 : n - 1;
      for (let i = 0; i < 400 && pos >= 0 && pos <= n - 1; i++) {
        interpolateFrame(rec, pos, scratch);
        pos += speed;
      }
    }
    assert.equal(fingerprint(rec), before, `${label}: the recording changed while scrubbing`);
    assert.equal(JSON.stringify(run.result), resultBefore, `${label}: the result changed while scrubbing`);
    assert.equal(JSON.stringify(rec.result), resultBefore, `${label}: recording.result changed while scrubbing`);
    assert.equal(JSON.stringify(run.events), eventsBefore, `${label}: the event log changed while scrubbing`);
  }
});

test('rule 10: scrubbing is a pure function of the position (history-independent, exact on stored frames)', () => {
  const [, play, seed] = PLAYS[0];
  const rec = deepFreeze(runPlay(play, { seed, record: true }).recording);
  const n = frameCount(rec);
  const rnd = testRng(99);
  const scratch = {};
  // Reference pictures taken once, in order.
  const positions = [];
  for (let i = 0; i < 60; i++) positions.push(rnd() * (n - 1));
  const picture = (pos, out) => {
    const f = interpolateFrame(rec, pos, out);
    return JSON.stringify({ t: f.t, phase: f.phase, p: f.p, ball: f.ball, qb: f.qb });
  };
  const ref = positions.map((pos) => picture(pos));
  // Jump around randomly, then revisit every position in a shuffled order with a dirty, reused output object.
  for (let i = 0; i < 200; i++) scrub(rec, rnd, scratch);
  const order = positions.map((_, i) => i).sort(() => rnd() - 0.5);
  for (const i of order) {
    assert.equal(picture(positions[i], scratch), ref[i], `position ${positions[i].toFixed(3)} showed a different picture on the second visit`);
    for (let k = 0; k < 3; k++) scrub(rec, rnd, scratch);
  }
  // Integer positions are exactly the stored frames (no drift, no smoothing of the truth).
  for (const tick of [0, 1, 17, Math.floor(n / 2), n - 2, n - 1]) {
    const stored = frameAt(rec, tick);
    assert.equal(stored, rec.frames[tick], 'frameAt must return the stored frame');
    const f = interpolateFrame(rec, tick, scratch);
    assert.deepEqual(Array.from(f.p), Array.from(stored.p));
    assert.deepEqual(Array.from(f.ball), Array.from(stored.ball));
    assert.notEqual(f.p, stored.p, 'interpolateFrame must hand out its own arrays, never the recording\'s');
  }
  // Out-of-range positions clamp to the first / last frame.
  assert.equal(frameAt(rec, -5), rec.frames[0]);
  assert.equal(frameAt(rec, n + 5), rec.frames[n - 1]);
  // The final frame shows the recorded end of the play.
  assert.equal(rec.frames[n - 1].phase, 'dead');
});

test('rule 10: scrubbing never touches the simulator - re-running the play afterwards gives the identical recording', () => {
  for (const [label, play, seed] of PLAYS) {
    const first = runPlay(play, { seed, record: true });
    const json = serialize(first.recording);
    const rnd = testRng(seed + 2);
    const scratch = {};
    for (let i = 0; i < 300; i++) scrub(first.recording, rnd, scratch);
    const second = runPlay(play, { seed, record: true });
    assert.ok(serialize(second.recording) === json, `${label}: re-running the play after scrubbing gave a different recording`);
    assert.equal(JSON.stringify(second.result), JSON.stringify(first.result));
    // A saved-and-loaded recording replays exactly like the original.
    const loaded = deserialize(json);
    const rndA = testRng(7);
    const rndB = testRng(7);
    for (let i = 0; i < 100; i++) {
      assert.equal(JSON.stringify(scrub(loaded, rndA, {})), JSON.stringify(scrub(first.recording, rndB, {})), `${label}: a deserialized recording scrubs differently`);
    }
    assert.ok(serialize(loaded) === json, `${label}: scrubbing a deserialized recording changed it`);
  }
});
