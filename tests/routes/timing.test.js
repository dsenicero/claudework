// Route timing: depth, speed, release delays, per-leg speed, pauses, and the planning helpers the QB relies on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import {
  routeWaypoints, routeProgress, timeToBreak, nextBreakInfo, expectedRouteDuration, projectRoutePosition,
  expectedPosition, isReleased, routeBreaks, GETOFF_FRAC,
} from '../../src/sim/routeRunner.js';
import { receiver, route, routeWorld, trace, tick, flatAttrs, firstTime, LOS } from './helpers.js';

const digRoute = (depth, cut = 'sharp') => route([[depth + 0.5, 0, cut], [depth + 0.5, 14]], { name: 'dig' });

function runDig(depth, attrs, seconds = 7) {
  const p = receiver({ attrs, route: digRoute(depth), y: 10 });
  const w = routeWorld([p]);
  const est = expectedRouteDuration(p, p.route, LOS);
  const tr = trace(w, p, seconds);
  const b = routeBreaks(w, p.idx)[0];
  return { p, w, tr, est, breakT: b ? b.tick * DT : Infinity, endT: p.brain.rr.endTick >= 0 ? p.brain.rr.endTick * DT : Infinity };
}

test('integrity rule 1: a deeper dig takes longer to reach the break and the end', () => {
  const attrs = flatAttrs(80);
  const runs = [8, 12, 16, 20].map((d) => runDig(d, attrs));
  for (let i = 1; i < runs.length; i++) {
    const dBreak = runs[i].breakT - runs[i - 1].breakT;
    const dEnd = runs[i].endT - runs[i - 1].endT;
    // 4 more yards of stem at 8-10 yd/s is 0.4-0.5 s
    assert.ok(dBreak > 0.3 && dBreak < 0.8, `break ${dBreak.toFixed(2)} s later per 4 yd`);
    assert.ok(dEnd > 0.3 && dEnd < 0.8, `end ${dEnd.toFixed(2)} s later per 4 yd`);
    assert.ok(runs[i].est > runs[i - 1].est + 0.3, 'expectedRouteDuration grows with depth');
  }
  for (const r of runs) {
    assert.ok(Number.isFinite(r.endT), 'the route was finished');
    assert.ok(Math.abs(r.est - r.endT) < 0.35, `expectedRouteDuration ${r.est.toFixed(2)} vs simulated ${r.endT.toFixed(2)}`);
  }
});

test('the break happens where it is drawn, not on a clock', () => {
  for (const depth of [6, 10, 15]) {
    const r = runDig(depth, flatAttrs(75));
    const b = routeBreaks(r.w, r.p.idx)[0];
    assert.ok(Math.abs(b.x - (LOS + depth)) < 0.6, `break logged at ${(b.x - LOS).toFixed(2)} yd for a ${depth} yd dig`);
    const ev = r.w.events.find((e) => e.type === 'route_break');
    assert.equal(ev.actor, 'Z');
    assert.equal(ev.tick, b.pushTick, 'logged when he pushes off out of the plant');
    assert.equal(ev.data.startTick, b.tick);
    assert.ok(b.pushTick > b.tick && b.pushTick - b.tick < 30);
    assert.ok(Math.abs(ev.data.depth - depth) < 0.01);
    assert.equal(ev.data.angleDeg, 90);
    assert.ok(Math.abs(ev.data.angle - Math.PI / 2) < 0.01);
    assert.ok(ev.data.speedIn > ev.data.speedOut, 'he slowed for it');
    assert.equal(ev.data.cut, 'sharp');
    assert.equal(ev.data.leg, 0);
  }
});

test('integrity rule 2: 99 speed beats 70 speed by a meaningful, physical margin (not a teleport)', () => {
  const fast = runDig(15, flatAttrs(80, { spd: 99, acc: 90 }));
  const slow = runDig(15, flatAttrs(80, { spd: 70, acc: 90 }));
  // over a 15 yd stem from a standing start (same acceleration, both braking for the cut) the gap is a few steps ...
  assert.ok(fast.breakT < slow.breakT - 0.05, `break ${fast.breakT.toFixed(2)} vs ${slow.breakT.toFixed(2)}`);
  // ... and it keeps growing across the field
  assert.ok(fast.endT < slow.endT - 0.2, `end ${fast.endT.toFixed(2)} vs ${slow.endT.toFixed(2)}`);
  assert.ok(slow.endT - fast.endT > (slow.breakT - fast.breakT) + 0.08, 'the lead grows after the break');
  assert.ok(slow.endT - fast.endT < 1.2, 'but not by an absurd amount');
  // a go route: yards covered after 3 s
  const go = (spd) => {
    const p = receiver({ attrs: flatAttrs(80, { spd }), route: route([[40, 0]]) });
    const w = routeWorld([p]);
    trace(w, p, 3);
    return p.x - p.homeX;
  };
  const gap = go(99) - go(70);
  assert.ok(gap > 2 && gap < 6, `99 speed is ${gap.toFixed(1)} yd ahead after 3 s`);
  assert.ok(expectedRouteDuration(fast.p, fast.p.route, LOS) < expectedRouteDuration(slow.p, slow.p.route, LOS) - 0.2);
});

test('nobody moves before the snap reaction: the get-off scales with reaction time', () => {
  const firstMove = (rea) => {
    const p = receiver({ attrs: flatAttrs(80, { rea }), route: route([[20, 0]]) });
    const w = routeWorld([p]);
    const tr = trace(w, p, 1);
    assert.equal(tr[0].state, 'stance');
    return { t: firstTime(tr, (s) => s.speed > 0.05), getOff: p.brain.rr.getOff * DT, rt: p.d.reactionTime };
  };
  const quick = firstMove(99);
  const slow = firstMove(30);
  assert.ok(quick.t < slow.t, `${quick.t} vs ${slow.t}`);
  assert.ok(Math.abs(quick.getOff - GETOFF_FRAC * quick.rt) <= DT);
  assert.ok(quick.t >= quick.getOff && quick.t <= quick.getOff + 3 * DT);
  assert.ok(slow.t >= slow.getOff && slow.t <= slow.getOff + 3 * DT);
});

test('release delay is honoured: he waits in his stance, then runs the same route later', () => {
  const run = (releaseDelay) => {
    const p = receiver({ attrs: flatAttrs(80), route: route([[10.5, 0, 'sharp'], [10.5, 10]], { releaseDelay }) });
    const w = routeWorld([p]);
    const tr = trace(w, p, 5);
    return { p, w, tr, move: firstTime(tr, (s) => s.speed > 0.05), breakT: routeBreaks(w, p.idx)[0].tick * DT };
  };
  const a = run(0);
  const b = run(0.8);
  assert.ok(b.move >= 0.8, `first step at ${b.move.toFixed(2)} s`);
  assert.ok(Math.abs(b.move - a.move - 0.8) <= 2 * DT);
  assert.ok(Math.abs(b.breakT - a.breakT - 0.8) <= 2 * DT, 'the whole route is shifted by the delay');
  for (const s of b.tr) {
    if (s.t < 0.8) {
      assert.equal(s.state, 'stance');
      assert.ok(Math.abs(s.x - b.p.homeX) < 1e-9 && Math.abs(s.y - b.p.homeY) < 1e-9, 'he has not left his spot');
    }
  }
  assert.equal(isReleased(b.p), true);
  // isReleased flips exactly when he goes
  const c = receiver({ attrs: flatAttrs(80), route: route([[10, 0]], { releaseDelay: 0.5 }) });
  const wc = routeWorld([c]);
  for (let i = 0; i < 29; i++) tick(wc);
  assert.equal(isReleased(c), false);
  for (let i = 0; i < 12; i++) tick(wc);
  assert.equal(isReleased(c), true);
  assert.ok(expectedRouteDuration(b.p, b.p.route, LOS) - expectedRouteDuration(a.p, a.p.route, LOS) > 0.79);
});

test('per-point speed fractions cap the pace of the leg that arrives at the point', () => {
  const p = receiver({ attrs: flatAttrs(80), route: route([[12, 0, 'speed', 0.6], [30, 0, 'sharp', 1]]) });
  const w = routeWorld([p]);
  const tr = trace(w, p, 4);
  const vm = p.d.maxSpeed;
  let peakFirst = 0;
  let peakSecond = 0;
  for (const s of tr) {
    if (s.x < LOS + 11) peakFirst = Math.max(peakFirst, s.speed);
    else peakSecond = Math.max(peakSecond, s.speed);
  }
  assert.ok(peakFirst <= 0.6 * vm + 1e-6, `first leg peaked at ${(peakFirst / vm).toFixed(2)} of top speed`);
  assert.ok(peakFirst > 0.55 * vm);
  assert.ok(peakSecond > 0.9 * vm, 'then he opens up');
});

test('a pause holds him on the spot (hitch settle), and costs exactly that much time', () => {
  const run = (pause) => {
    const p = receiver({ attrs: flatAttrs(80), route: route([[6, 0, 'sharp', 1, pause], [6, 8]]) });
    const w = routeWorld([p]);
    const tr = trace(w, p, 5);
    return { p, tr, end: p.brain.rr.endTick * DT };
  };
  const a = run(0.5);
  const still = a.tr.filter((s) => s.phase === 'hold');
  assert.ok(still.length >= 28 && still.length <= 32, `${still.length} ticks of hold`);
  const lateHold = still.slice(10);
  for (const s of lateHold) assert.ok(s.speed < 0.6, 'standing during the hold');
  assert.ok(Math.abs(still[still.length - 1].x - (LOS + 5.5)) < 0.8, 'held at the hitch point');
  const b = run(1.0);
  assert.ok(Math.abs(b.end - a.end - 0.5) < 0.06, `a longer pause delays the rest of the route (${(b.end - a.end).toFixed(2)} s)`);
});

test('projectRoutePosition is accurate on straight stems (within 1.5 yd over 0.5 s, much better typically)', () => {
  for (const attrs of [flatAttrs(60), flatAttrs(85), flatAttrs(99)]) {
    const p = receiver({ attrs, route: route([[30, 4]]) });
    const w = routeWorld([p]);
    const pending = [];
    let worst = 0;
    for (let i = 0; i < 150; i++) {
      tick(w);
      for (const q of pending) {
        if (q.tick === w.tick) {
          const err = Math.hypot(q.x - p.x, q.y - p.y);
          if (err > worst) worst = err;
        }
      }
      if (i % 6 === 0) {
        const o = projectRoutePosition(w, p.idx, 0.5, {});
        pending.push({ tick: w.tick + 30, x: o.x, y: o.y });
      }
    }
    assert.ok(worst < 0.5, `worst 0.5 s projection error ${worst.toFixed(2)} yd`);
  }
});

test('projectRoutePosition follows the route through a break and a release delay; expectedPosition is the same thing', () => {
  const p = receiver({ attrs: flatAttrs(85), route: route([[12.5, 0, 'sharp'], [12.5, 14]], { releaseDelay: 0.4 }), y: 10 });
  const w = routeWorld([p]);
  // before the release the projection already accounts for the wait
  const o0 = projectRoutePosition(w, p.idx, 0.3, {});
  assert.ok(Math.abs(o0.x - p.x) < 1e-9, 'still in his stance 0.3 s from now');
  const pending = [];
  let worst = 0;
  for (let i = 0; i < 260; i++) {
    tick(w);
    for (const q of pending) if (q.tick === w.tick) worst = Math.max(worst, Math.hypot(q.x - p.x, q.y - p.y));
    if (i % 5 === 0) {
      const o = projectRoutePosition(w, p.idx, 1.0, {});
      const e = expectedPosition(w, p.idx, 1.0, {});
      assert.deepEqual(o, e);
      pending.push({ tick: w.tick + 60, x: o.x, y: o.y });
    }
  }
  assert.ok(worst < 1.6, `worst 1.0 s projection error through the break ${worst.toFixed(2)} yd`);
  assert.equal(projectRoutePosition(w, 0, 1, {}), null, 'the QB runs no route');
  // past the end of a 'continue' route the projection keeps going along the last leg
  const far = projectRoutePosition(w, p.idx, 0.5, {});
  assert.ok(far.done);
  assert.ok(far.y > p.y + 3);
});

test('routeProgress, timeToBreak and nextBreakInfo describe where he is on his route', () => {
  const p = receiver({ attrs: flatAttrs(85), route: route([[10.5, 0, 'sharp'], [10.5, 10, 'round'], [20, 16]]), y: 10 });
  const w = routeWorld([p]);
  const wps = routeWaypoints(w, p.idx);
  assert.equal(wps.length, 3);
  assert.ok(Math.abs(wps[0].turn - Math.PI / 2) < 1e-9);
  assert.equal(wps[0].depthClass, 'medium');
  assert.ok(wps[0].vCut > 2 && wps[0].vCut < 0.75 * p.d.maxSpeed);
  assert.ok(wps[0].plantSec > 0.05);
  assert.ok(wps[1].lead > 0, 'the round cut starts early');
  const pr0 = routeProgress(w, p.idx, {});
  assert.deepEqual([pr0.leg, pr0.legs, pr0.released, pr0.done, pr0.frac], [0, 3, false, false, 0]);
  const ttb0 = timeToBreak(w, p.idx);
  const nb0 = nextBreakInfo(w, p.idx, {});
  assert.equal(nb0.leg, 0);
  assert.equal(nb0.cut, 'sharp');
  assert.ok(Math.abs(nb0.dist - 10.5) < 1e-6);
  assert.ok(Math.abs(nb0.depth - 10) < 1e-6);
  assert.ok(Math.abs(nb0.eta - ttb0) < 1e-9);
  assert.ok(Math.abs(nb0.outY - 1) < 1e-9 && Math.abs(nb0.outX) < 1e-9);
  let prevFrac = 0;
  let prevTtb = ttb0;
  let actualBreak = -1;
  let predictedAtStart = ttb0;
  for (let i = 0; i < 330; i++) {
    tick(w);
    const pr = routeProgress(w, p.idx, {});
    assert.ok(pr.frac >= prevFrac - 0.02, 'progress does not run backwards');
    prevFrac = pr.frac;
    if (pr.leg === 0) {
      const ttb = timeToBreak(w, p.idx);
      assert.ok(ttb <= prevTtb + 0.05, 'the countdown to the break counts down');
      prevTtb = ttb;
    } else if (actualBreak < 0) {
      actualBreak = w.tick * DT;
      const nb = nextBreakInfo(w, p.idx, {});
      assert.equal(nb.leg, 1, 'now the round cut is next');
      assert.equal(nb.cut, 'round');
    }
  }
  assert.ok(Math.abs(actualBreak - predictedAtStart) < 0.2, `timeToBreak at the snap ${predictedAtStart.toFixed(2)} s vs actual ${actualBreak.toFixed(2)} s`);
  const end = routeProgress(w, p.idx, {});
  assert.equal(end.done, true);
  assert.equal(end.frac, 1);
  assert.equal(timeToBreak(w, p.idx), Infinity);
  assert.equal(nextBreakInfo(w, p.idx, {}), null);
  assert.equal(routeProgress(w, 0, {}), null);
  assert.equal(routeWaypoints(w, 0), null);
  assert.equal(timeToBreak(w, 0), Infinity);
});

test('expectedRouteDuration is a pure function of the player and the route', () => {
  const p = receiver({ attrs: flatAttrs(80), route: digRoute(12) });
  const before = JSON.stringify(p.route);
  const a = expectedRouteDuration(p, p.route, LOS);
  const b = expectedRouteDuration(p, p.route, LOS);
  assert.equal(a, b);
  assert.equal(JSON.stringify(p.route), before);
  assert.equal(p.brain.rr, undefined, 'no state was created');
  const detail = {};
  expectedRouteDuration(p, p.route, LOS, detail);
  assert.ok(detail.toFirstBreak > 1 && detail.toFirstBreak < detail.total);
  // better route runners finish the same route sooner; a hitch pause and a release delay add their time
  const elite = receiver({ attrs: flatAttrs(80, { mrr: 99, cod: 99, agi: 99 }), route: digRoute(12) });
  const poor = receiver({ attrs: flatAttrs(80, { mrr: 40, cod: 40, agi: 40 }), route: digRoute(12) });
  assert.ok(expectedRouteDuration(elite, elite.route, LOS) < expectedRouteDuration(poor, poor.route, LOS) - 0.15);
  assert.equal(expectedRouteDuration(p, null), 0);
  assert.equal(expectedRouteDuration(p, { points: [] }), 0);
});
