// Ball in the air (SPEC section 5): every coverage defender breaks on the throw after HIS reaction delay and only once
// he has seen it; interception angle vs playing through the catch point; lane defenders; pre-throw reads; hand-over.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import { makeZone } from '../../src/defense/zones.js';
import { BREAK_RANGE, HANDS_CUE_SEC, currentResponsibility, describeDefender, update as updateCoverage } from '../../src/sim/coverageBrain.js';
import { runPlay } from '../../src/sim/engine.js';
import { buildPlay } from '../../src/offense/playbuilder.js';
import { COVERAGE_IDS } from '../../src/defense/coverages.js';
import { buildWorld, run, P, LOS, BALL_Y, eventsOf, launchBall, flyBall, man } from './helpers.js';

const NO_ERRORS = { mentalErrorScale: 0, defCommErrorRate: 0, perceptionNoise: 0, zoneBreakAggression: 0 };
const zone = (id) => makeZone(id, { ballY: BALL_Y, losX: LOS });
const custom = (dx, dy) => ({ type: 'zone', zone: 'custom', landmark: { dx, dy }, width: 8, depth: 8 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const breakOf = (w, id) => eventsOf(w, 'break_on_ball').find((e) => e.actor === id);

// Two defenders mirrored about the throw line, a ball thrown down the middle to (LOS + 14, BALL_Y).
function twins(attrsA, attrsB, opts = {}) {
  const w = buildWorld({
    params: NO_ERRORS, seed: opts.seed ?? 1,
    defenders: [
      { id: 'A', pos: 'S', x: LOS + 12, y: BALL_Y + 6, rating: 75, attrs: attrsA, assignment: custom(12, 6) },
      { id: 'B', pos: 'S', x: LOS + 12, y: BALL_Y - 6, rating: 75, attrs: attrsB, assignment: custom(12, -6) },
    ],
  });
  run(w, 1.5);
  return w;
}

test('defenders break on the ball only after their own reaction time: a slower reactor breaks later', () => {
  const w = twins({ rea: 99 }, { rea: 25 });
  const throwTick = w.tick;
  launchBall(w, LOS + 14, BALL_Y, 1.1);
  const first = { A: -1, B: -1 };
  run(w, 2.5, (wd) => {
    for (const id of ['A', 'B']) if (first[id] < 0 && P(wd, id).state === 'break_on_ball') first[id] = wd.tick;
  }, flyBall);
  const a = P(w, 'A');
  const b = P(w, 'B');
  assert.ok(first.A > 0 && first.B > 0, 'both break');
  assert.ok((first.A - throwTick) * DT >= a.d.reactionTime - DT, `A broke ${((first.A - throwTick) * DT).toFixed(2)} s after the release (reaction ${a.d.reactionTime.toFixed(2)})`);
  assert.ok((first.B - throwTick) * DT >= b.d.reactionTime - DT, `B broke ${((first.B - throwTick) * DT).toFixed(2)} s after the release (reaction ${b.d.reactionTime.toFixed(2)})`);
  assert.ok(first.B - first.A >= Math.round((b.d.reactionTime - a.d.reactionTime) / DT) - 1, `the slow reactor is later by the difference in reaction time (${first.B - first.A} ticks)`);
  assert.ok(first.B > first.A + 5);
  const ea = breakOf(w, 'A');
  const eb = breakOf(w, 'B');
  assert.match(ea.text, /^A breaks on the ball from \d+\.\d yd, 0\.\d\d s after the release, and /);
  assert.ok(eb.data.reaction > ea.data.reaction + 0.08, `logged reactions ${ea.data.reaction} / ${eb.data.reaction}`);
  assert.equal(eventsOf(w, 'break_on_ball').length, 2, 'one event per defender');
  // and before that they were still playing their zone
  assert.equal(currentResponsibility(w, a.idx).kind, 'ball');
  assert.match(describeDefender(w, a.idx), /breaking on the ball/);
});

test('ball skills shorten the time it takes to judge the flight; the faster break gets closer to the catch point', () => {
  const w = twins({ rea: 70, bsk: 99, cth: 99 }, { rea: 70, bsk: 10, cth: 10 });
  launchBall(w, LOS + 14, BALL_Y, 0.9);
  run(w, 1.5 + 0.9, null, flyBall);
  const ea = breakOf(w, 'A');
  const eb = breakOf(w, 'B');
  assert.ok(ea.tick < eb.tick, `ball skills: ${ea.tick} < ${eb.tick}`);
  const spot = { x: LOS + 14, y: BALL_Y };
  assert.ok(dist(P(w, 'A'), spot) < dist(P(w, 'B'), spot) - 0.2, 'and he is closer when the ball arrives');
});

test('he takes an interception angle when he can beat the ball there, plays through the catch point when he cannot', () => {
  const w = buildWorld({
    params: NO_ERRORS,
    defenders: [
      { id: 'NEAR', pos: 'S', x: LOS + 13, y: BALL_Y + 4, rating: 80, assignment: custom(13, 4) },
      { id: 'FAR', pos: 'S', x: LOS + 16, y: BALL_Y - 13, rating: 80, assignment: custom(16, -13) },
      { id: 'GONE', pos: 'S', x: LOS + 30, y: BALL_Y + 22, rating: 80, assignment: custom(30, 22) },
    ],
  });
  run(w, 1.2);
  launchBall(w, LOS + 15, BALL_Y, 1.2);
  let nearAtArrival = Infinity;
  run(w, 1.2 + 1.2, (wd) => { if (wd.ball.state === 'air') nearAtArrival = dist(P(wd, 'NEAR'), { x: LOS + 15, y: BALL_Y }); }, flyBall);
  const near = breakOf(w, 'NEAR');
  const far = breakOf(w, 'FAR');
  assert.equal(near.data.angle, 'intercept');
  assert.match(near.text, /undercuts the throw/);
  assert.ok(near.data.eta <= near.data.ballTime + 0.25);
  assert.ok(nearAtArrival < 1.3, `he is at the landing point when the ball gets there (${nearAtArrival.toFixed(2)} yd)`);
  assert.equal(far.data.angle, 'catch_point');
  assert.match(far.text, /drives through the catch point/);
  assert.ok(far.data.eta > far.data.ballTime);
  assert.ok(dist(P(w, 'FAR'), { x: LOS + 15, y: BALL_Y }) < 13 - 4, 'he still drives on it');
  assert.equal(P(w, 'FAR').state, 'break_on_ball');
  assert.ok(P(w, 'FAR').intent.accelMul > 1, 'with his closing burst');
  // outside BREAK_RANGE and not under the flight path: no play on the ball - but the ball is thrown in front of
  // this deep defender, so he stops gaining depth and rallies to the catch (he does not guard grass)
  assert.ok(dist({ x: LOS + 30, y: BALL_Y + 22 }, { x: LOS + 15, y: BALL_Y }) > BREAK_RANGE);
  const gone = breakOf(w, 'GONE');
  assert.equal(gone.data.angle, 'rally');
  assert.match(gone.text, /rallies to the throw/);
  assert.ok(dist(P(w, 'GONE'), { x: LOS + 15, y: BALL_Y }) < dist({ x: LOS + 30, y: BALL_Y + 22 }, { x: LOS + 15, y: BALL_Y }) - 3, 'he closes on the catch');
  assert.ok(P(w, 'GONE').x > LOS + 15, 'from over the top');
});

test('an underneath defender under the flight path steps into the throwing lane (tip chance); a ball over his head is left alone', () => {
  const build = () => buildWorld({
    params: NO_ERRORS,
    defenders: [{ id: 'LB', pos: 'ILB', x: LOS + 6, y: BALL_Y + 3.3, rating: 80, assignment: custom(6, 3.3) }],
  });
  // a line drive to the left hash at 16 yd: it passes a yard inside the linebacker, low enough to get a hand on
  const low = build();
  run(low, 1.2);
  const y0 = P(low, 'LB').y;
  launchBall(low, LOS + 16, BALL_Y + 4.6, 0.75);
  let closest = Infinity;
  let stepTo = null;
  run(low, 2.3, (wd) => {
    if (wd.ball.state !== 'air') return;
    closest = Math.min(closest, dist(P(wd, 'LB'), wd.ball));
    if (!stepTo && P(wd, 'LB').state === 'break_on_ball') stepTo = { x: P(wd, 'LB').intent.tx, y: P(wd, 'LB').intent.ty };
  }, flyBall);
  const e = breakOf(low, 'LB');
  assert.ok(e, 'he reacts to the ball coming by');
  assert.equal(e.data.angle, 'lane');
  assert.match(e.text, /steps into the throwing lane/);
  assert.ok(stepTo.y < y0 - 0.5 && Math.abs(stepTo.x - (LOS + 6)) < 2.5, `he steps inside, into the flight path (${(y0 - stepTo.y).toFixed(2)} yd)`);
  assert.ok(closest < 3.2, `the ball passes within ${closest.toFixed(2)} yd of him (ground distance + height)`);
  // a deep lob over the top: far too high when it passes him
  const high = build();
  run(high, 1.2);
  launchBall(high, LOS + 45, BALL_Y + 14, 3.2);
  run(high, 2.6, null, flyBall);
  assert.equal(breakOf(high, 'LB'), undefined, 'he does not jump at a ball 5 yards over his head 30 yards from where it lands');
  assert.equal(P(high, 'LB').state, 'zone');
});

function trailWorld(attrs) {
  // a go route down the left sideline, the corner in trail-man on the receiver's hip (his back to the quarterback);
  // a zone safety in the middle with his eyes on the quarterback, the same distance from where the ball comes down
  return buildWorld({
    params: NO_ERRORS,
    receivers: [{ id: 'X', x: LOS, y: 44, rating: 80, attrs: { spd: 85 }, path: [{ x: LOS + 70, y: 44 }] }],
    defenders: [
      { id: 'CB', x: LOS + 1, y: 43, rating: 80, attrs: { spd: 85, rea: 70, ...attrs }, assignment: man('X', 'trail', 'inside', 1) },
      { id: 'FS', pos: 'S', x: LOS + 30, y: 35, rating: 80, attrs: { spd: 85, rea: 70 }, assignment: custom(30, 35 - BALL_Y) },
    ],
  });
}

test('a trail-man defender with his back to the ball reacts late, off the receiver\'s hands; a zone defender who sees the throw reacts after his reaction time', () => {
  const lateness = (attrs) => {
    const w = trailWorld(attrs);
    run(w, 2.4);
    const cb = P(w, 'CB');
    assert.equal(cb.brain.lookAt, P(w, 'X').idx, 'his eyes are on his man');
    assert.ok(P(w, 'X').x > cb.x, 'he is trailing');
    const throwTick = w.tick;
    const x = P(w, 'X');
    const flight = 1.6;
    launchBall(w, x.x + x.vx * flight, 44, flight);
    // the receiver turns his head and gets his hands ready over the last part of the flight: that body language
    // (perception's FLAG_TRACKING, seen one reaction time late) is the only cue the trailing corner has
    const turnAt = 2.4 + flight - HANDS_CUE_SEC - 0.4;
    run(w, 2.4 + flight + 0.1, (wd) => { if (wd.time >= turnAt) P(wd, 'X').state = 'track_ball'; }, flyBall);
    const ecb = breakOf(w, 'CB');
    const efs = breakOf(w, 'FS');
    return { w, cb: ecb ? (ecb.tick - throwTick) * DT : Infinity, fs: efs ? (efs.tick - throwTick) * DT : Infinity, flight, rt: cb.d.reactionTime };
  };
  const r = lateness({});
  assert.ok(r.fs < 0.6, `the safety sees it leave the hand: breaks after ${r.fs.toFixed(2)} s`);
  assert.ok(r.cb > r.fs + 0.4, `the trailing corner only reacts ${r.cb.toFixed(2)} s after the release`);
  assert.ok(r.cb >= r.flight - HANDS_CUE_SEC - 0.4 - 0.05, 'not before the receiver shows his hands');
  assert.ok(r.cb < r.flight, 'but he does play the catch point');
  // ball skills buy him a little time on the hands cue
  const good = lateness({ bsk: 99, cth: 99 });
  const bad = lateness({ bsk: 5, cth: 5 });
  assert.ok(good.cb < bad.cb - 0.1, `ball skills: ${good.cb.toFixed(2)} vs ${bad.cb.toFixed(2)} s`);
});

test('before the throw: the windup is public, defenders react to it only after their reaction time and only by leaning harder', () => {
  const build = (windup) => {
    const w = buildWorld({
      params: { ...NO_ERRORS, zoneBreakAggression: 0.5 },
      defenders: [{ id: 'MIKE', pos: 'ILB', x: LOS + 10, y: BALL_Y, rating: 75, attrs: { rea: 60 }, assignment: zone('middle_hook') }],
    });
    w.qb.lookX = LOS + 12;
    w.qb.lookY = BALL_Y + 12;
    run(w, 2.2);
    const y0 = P(w, 'MIKE').y;
    const t0 = w.tick;
    let moved = -1;
    run(w, 3.2, (wd) => { if (moved < 0 && P(wd, 'MIKE').y > y0 + 0.15) moved = wd.tick - t0; }, (wd) => { if (windup) P(wd, 'QB').state = 'qb_windup'; });
    return { lean: P(w, 'MIKE').y - BALL_Y, y0: y0 - BALL_Y, moved, rt: P(w, 'MIKE').d.reactionTime };
  };
  const calm = build(false);
  const wound = build(true);
  assert.ok(Math.abs(calm.lean - calm.y0) < 0.2, 'no windup: he holds his lean');
  assert.ok(wound.lean > calm.lean + 1, `windup: he drives toward the quarterback's shoulders (${wound.lean.toFixed(2)} vs ${calm.lean.toFixed(2)})`);
  assert.ok(wound.moved * DT >= wound.rt - DT, `but only ${(wound.moved * DT).toFixed(2)} s later (reaction ${wound.rt.toFixed(2)})`);
  // there is no ball yet: nobody is "breaking on the ball"
  assert.ok(wound.lean < 8);
});

test('after the catch or an interception the coverage brain hands over to pursuit: it writes no intents', () => {
  for (const phase of ['after_catch', 'return']) {
    const w = twins({}, {});
    const a = P(w, 'A');
    a.intent.accelMul = 1.3;
    a.brain.cov.burst = true;
    w.phase = phase;
    const before = JSON.stringify(P(w, 'B').intent);
    a.intent.tx = 1;
    a.intent.ty = 2;
    a.state = 'pursue';
    updateCoverage(w);
    assert.equal(a.intent.accelMul, 1, 'the break burst is cleared');
    assert.deepEqual([a.intent.tx, a.intent.ty, a.state], [1, 2, 'pursue'], 'pursuit\'s intent is left alone');
    assert.equal(JSON.stringify(P(w, 'B').intent), before);
  }
  const dead = twins({}, {});
  dead.phase = 'dead';
  const snap = JSON.stringify(dead.players.map((p) => [p.intent, p.state]));
  updateCoverage(dead);
  assert.equal(JSON.stringify(dead.players.map((p) => [p.intent, p.state])), snap);
});

test('real plays: break_on_ball events are perception-timed for every coverage and never precede the release', () => {
  let total = 0;
  for (const coverageId of COVERAGE_IDS) {
    for (const seed of [3, 8]) {
      const play = buildPlay({ formationId: 'gun_trips_r', personnel: '11', conceptId: 'dagger', defense: { personnel: 'nickel', frontId: 'over', coverageId }, seed });
      const out = runPlay(play, { seed, record: 'light' });
      const rel = out.events.find((e) => e.type === 'throw_release' || e.type === 'throwaway');
      const breaks = out.events.filter((e) => e.type === 'break_on_ball');
      if (!rel) { assert.equal(breaks.length, 0, `${coverageId}: no throw, no break`); continue; }
      for (const e of breaks) {
        const p = out.world.players[out.world.byId[e.actor]];
        assert.equal(p.team, 'D');
        assert.ok(e.tick - rel.tick >= Math.round(p.d.reactionTime / DT) - 1, `${coverageId} ${e.actor}: broke ${e.tick - rel.tick} ticks after the release, reaction ${p.d.reactionTime.toFixed(2)} s`);
        assert.ok(['intercept', 'catch_point', 'lane', 'rally'].includes(e.data.angle));
        assert.ok(e.data.dist <= BREAK_RANGE || e.data.angle === 'lane' || e.data.angle === 'rally');
        total++;
      }
      assert.equal(new Set(breaks.map((e) => e.actor)).size, breaks.length, `${coverageId}: one break event per defender`);
    }
  }
  assert.ok(total > 20, `break_on_ball events seen: ${total}`);
});
