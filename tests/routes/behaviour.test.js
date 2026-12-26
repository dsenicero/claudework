// Route-runner behaviours beyond plain timing: press releases, check-and-release, option routes, what he does when the
// route is over, the scramble drill and playing the ball in the air. Small synthetic worlds (tests/routes/helpers.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import { stepFlight, predictLanding } from '../../src/sim/ball.js';
import { reactionTicks } from '../../src/sim/perception.js';
import {
  isReleased, routeProgress, optionChoice, expectedOption, readOption, protectionThreat, projectRoutePosition,
  CHECK_RELEASE_MIN_SEC, SETTLE_MAX_DRIFT, PRESS_RANGE, OPTION_ERR_MAX,
} from '../../src/sim/routeRunner.js';
import { receiver, defender, route, routeWorld, trace, tick, flatAttrs, firstTime, LOS, BALL_Y } from './helpers.js';

const Y0 = 10;

// ---------------------------------------------------------------------------------------------------------------------
// Press release
// ---------------------------------------------------------------------------------------------------------------------

// A go route with (optionally) a corner standing `gap` yd in front of the receiver. Returns the time to get 8 yd
// downfield and how far he was pushed off his stem.
function runPress(rel, prs, gap = 1.0, dyOff = 0) {
  const p = receiver({ attrs: flatAttrs(75, { spd: 88, acc: 88, rel }), route: route([[30, 0]]), y: Y0 });
  const defs = prs === null ? [] : [defender({ attrs: flatAttrs(75, { prs }), x: p.x + gap, y: Y0 + dyOff })];
  const w = routeWorld([p], defs);
  const tr = trace(w, p, 4);
  let wide = 0;
  for (const s of tr) if (s.x < LOS + 6) wide = Math.max(wide, Math.abs(s.y - Y0));
  return { p, w, tr, t8: firstTime(tr, (s) => s.x >= LOS + 8), wide, press: p.brain.rr.press };
}

test('a press corner in his face costs time and widens the stem; a free release costs nothing', () => {
  const free = runPress(75, null);
  const jam = runPress(75, 95);
  assert.equal(free.press, null);
  assert.ok(jam.press, 'the jam is recorded in brain.rr.press');
  assert.equal(jam.w.players[jam.press.defIdx].id, 'CB1');
  assert.ok(jam.t8 - free.t8 > 0.35, `a strong jam costs real time (${(jam.t8 - free.t8).toFixed(2)} s)`);
  assert.ok(jam.t8 - free.t8 < 2.0, 'but he does get off the line');
  assert.ok(free.wide < 0.2, 'a free release is a straight stem');
  assert.ok(jam.wide > 0.6, `he has to work round the corner (${jam.wide.toFixed(2)} yd off the stem)`);
  assert.ok(Number.isFinite(jam.t8));
});

test('release (rel) against press (prs): both ratings move the time lost at the line', () => {
  const eliteRel = runPress(97, 90);
  const poorRel = runPress(40, 90);
  assert.ok(poorRel.t8 - eliteRel.t8 > 0.2, `rel matters (${(poorRel.t8 - eliteRel.t8).toFixed(2)} s)`);
  assert.ok(eliteRel.press.win > poorRel.press.win);
  const weakCb = runPress(75, 40);
  const strongCb = runPress(75, 97);
  assert.ok(strongCb.t8 - weakCb.t8 > 0.15, `prs matters (${(strongCb.t8 - weakCb.t8).toFixed(2)} s)`);
  assert.ok(strongCb.wide > weakCb.wide, 'a better jam pushes him wider');
});

test('the jam is contact: a corner playing off (beyond PRESS_RANGE) does not start one', () => {
  const off = runPress(75, 97, PRESS_RANGE + 5.5);
  assert.equal(off.press, null);
  const free = runPress(75, null);
  // he still has to run round the body later (a collision, not a jam), but the first yards are free
  const t3off = firstTime(off.tr, (s) => s.x >= LOS + 3);
  const t3free = firstTime(free.tr, (s) => s.x >= LOS + 3);
  assert.ok(Math.abs(t3off - t3free) < 0.02);
});

test('he releases away from the corner\'s leverage', () => {
  const insideShade = runPress(75, 90, 1.0, 0.5); // defender shaded toward +y
  const outsideShade = runPress(75, 90, 1.0, -0.5);
  const yAt = (r) => r.tr.find((s) => s.x >= r.p.homeX + 1.5).y;
  assert.ok(yAt(insideShade) < Y0, 'defender on his left: he goes right');
  assert.ok(yAt(outsideShade) > Y0, 'defender on his right: he goes left');
});

// ---------------------------------------------------------------------------------------------------------------------
// Check-and-release (integrity rule 7)
// ---------------------------------------------------------------------------------------------------------------------

function back(role, releaseDelay) {
  return receiver({
    id: 'RB', pos: 'RB', role, attrs: flatAttrs(75), x: LOS - 5, y: BALL_Y - 2,
    route: route([[-2, -2, 'round', 0.8], [3, -5, 'round', 0.85]], { releaseDelay, afterEnd: 'settle' }),
  });
}

test('a check_release back stays in protection for the whole check time, then leaks out', () => {
  const rb = back('check_release', 0.9);
  const w = routeWorld([rb]);
  const x0 = rb.x;
  const y0 = rb.y;
  let releasedAt = -1;
  for (let i = 0; i < 180; i++) {
    tick(w);
    if (releasedAt < 0 && isReleased(rb)) releasedAt = w.tick * DT;
    if (w.tick * DT < 0.9 - 1e-9) {
      assert.equal(isReleased(rb), false, `still protecting at ${(w.tick * DT).toFixed(2)} s`);
      assert.equal(rb.brain.rr.phase, 'protect');
      assert.ok(Math.abs(rb.x - x0) < 1e-9 && Math.abs(rb.y - y0) < 1e-9, 'routeRunner does not move a protecting back');
    }
  }
  assert.ok(releasedAt >= 0.9 - 1e-9 && releasedAt < 1.0, `released right after the check (${releasedAt.toFixed(2)} s)`);
  assert.ok(rb.x > LOS - 3 && rb.y < y0 - 2, 'and then he runs the route');
});

test('the check never takes less than CHECK_RELEASE_MIN_SEC even when the route carries no delay', () => {
  const rb = back('check_release', 0);
  const w = routeWorld([rb]);
  let releasedAt = -1;
  for (let i = 0; i < 120 && releasedAt < 0; i++) {
    tick(w);
    if (isReleased(rb)) releasedAt = w.tick * DT;
  }
  assert.ok(releasedAt >= CHECK_RELEASE_MIN_SEC - 1e-9, `released at ${releasedAt.toFixed(2)} s`);
});

test('he does not release while a free rusher threatens the quarterback, and goes once the rusher is picked up', () => {
  const rb = back('check_release', 0.6);
  const blitzer = defender({ id: 'WILL', pos: 'ILB', attrs: flatAttrs(80), x: LOS + 4, y: BALL_Y - 3 });
  const w = routeWorld([rb], [blitzer]);
  const qb = w.players[0];
  let pickedUpTick = -1;
  for (let i = 0; i < 150; i++) {
    tick(w, (world) => {
      // the blitzer runs at the quarterback until 1.6 s, when somebody locks him up
      if (world.tick * DT < 1.6) {
        blitzer.intent.tx = qb.x + 1.5;
        blitzer.intent.ty = qb.y;
        blitzer.intent.speed = 5;
        blitzer.intent.mode = 'run';
        blitzer.intent.arrive = true;
      } else if (pickedUpTick < 0) {
        pickedUpTick = world.tick;
        blitzer.engagedWith = 5;
        blitzer.intent.speed = 0;
        blitzer.intent.mode = 'stand';
      }
    });
    if (pickedUpTick < 0 && w.tick * DT > 0.75) {
      assert.equal(isReleased(rb), false, `stays in while the blitzer is free (${(w.tick * DT).toFixed(2)} s)`);
    }
  }
  assert.ok(pickedUpTick > 0);
  assert.equal(isReleased(rb), true, 'released once the threat is blocked');
  assert.ok(rb.brain.rr.releaseTick >= pickedUpTick);
});

test('protectionThreat reads perception: a deep, sitting linebacker is no threat; one walking down at the QB is', () => {
  const rb = back('check_release', 0.6);
  const lb = defender({ id: 'MIKE', pos: 'ILB', x: LOS + 4.5, y: BALL_Y });
  const w = routeWorld([rb], [lb]);
  for (let i = 0; i < 30; i++) tick(w);
  assert.equal(protectionThreat(w, rb.idx), -1);
  for (let i = 0; i < 40; i++) {
    tick(w, () => {
      lb.intent.tx = w.players[0].x;
      lb.intent.ty = w.players[0].y;
      lb.intent.speed = 7;
      lb.intent.mode = 'run';
    });
  }
  assert.equal(protectionThreat(w, rb.idx), lb.idx);
});

test('linePlay\'s duty flag (brain.lp.duty) and a lock-up both veto the release', () => {
  const a = back('check_release', 0.6);
  const wa = routeWorld([a]);
  a.brain.lp = { duty: true };
  for (let i = 0; i < 150; i++) tick(wa);
  assert.equal(isReleased(a), false, 'duty flagged: stays');
  a.brain.lp.duty = false;
  tick(wa);
  assert.equal(isReleased(a), true, 'flag cleared: leaves');

  const b = back('check_release', 0.6);
  const wb = routeWorld([b]);
  b.engagedWith = 11;
  for (let i = 0; i < 150; i++) tick(wb);
  assert.equal(isReleased(b), false, 'locked up with a rusher: stays');
});

test('integrity rule 7: a back whose role is block never runs his route, whatever route he carries', () => {
  const rb = back('block', 0);
  const w = routeWorld([rb]);
  assert.equal(rb.brain.rr, undefined, 'no route state at all');
  const x0 = rb.x;
  const y0 = rb.y;
  for (let i = 0; i < 240; i++) {
    tick(w);
    assert.equal(isReleased(rb), false);
  }
  assert.ok(Math.abs(rb.x - x0) < 1e-9 && Math.abs(rb.y - y0) < 1e-9);
  assert.equal(routeProgress(w, rb.idx), null);
  assert.equal(projectRoutePosition(w, rb.idx, 1), null);
  assert.equal(w.events.filter((e) => e.type === 'route_break').length, 0);
});

test('a check_release back does not leak out once the ball is gone', () => {
  const rb = back('check_release', 0.9);
  const w = routeWorld([rb]);
  for (let i = 0; i < 40; i++) tick(w);
  w.ball.state = 'air';
  w.ball.carrier = -1;
  w.ball.x = -50; // nowhere near anybody
  w.ball.y = -50;
  for (let i = 0; i < 100; i++) tick(w);
  assert.equal(isReleased(rb), false);
});

// ---------------------------------------------------------------------------------------------------------------------
// Option routes
// ---------------------------------------------------------------------------------------------------------------------

const IN_OUT = {
  kind: 'in_or_out',
  alternatives: [
    [{ dx: 8, dy: 0, cut: 'sharp', speed: 1 }, { dx: 8.5, dy: 7, cut: 'sharp', speed: 1 }], // in (toward the ball, +y from y = 10)
    [{ dx: 8, dy: 0, cut: 'sharp', speed: 1 }, { dx: 7.5, dy: -7, cut: 'sharp', speed: 1 }], // out
  ],
};
const SIT_RUN = {
  kind: 'sit_vs_zone',
  alternatives: [
    [{ dx: 3, dy: 6, cut: 'round', speed: 1 }, { dx: 3.2, dy: 8, cut: 'sharp', speed: 0.6 }], // sit in the hole
    [{ dx: 3, dy: 6, cut: 'round', speed: 1 }, { dx: 4, dy: 26, cut: 'speed', speed: 1 }], // keep running across
  ],
};

function optionRunner(opt, attrs = {}, after = 'continue') {
  const r = route(opt.alternatives[0].map((q) => [q.dx, q.dy, q.cut, q.speed]), { option: opt, afterEnd: after });
  return receiver({ attrs: flatAttrs(75, { awr: 99, prc: 99, ...attrs }), route: r, y: Y0 });
}

function runInOut(defDy, seed = 1, attrs = {}) {
  const p = optionRunner(IN_OUT, attrs);
  const d = defender({ x: LOS + 9, y: Y0 + defDy });
  const w = routeWorld([p], [d], { seed });
  const tr = trace(w, p, 3.2);
  return { p, w, tr, opt: p.brain.rr.opt, ev: w.events.find((e) => e.type === 'recognition' && e.data && e.data.kind === 'option_route') };
}

test('in-or-out option: he breaks away from the perceived leverage of the nearest defender', () => {
  const vsInside = runInOut(+2); // defender inside (toward the ball)
  const vsOutside = runInOut(-2);
  assert.equal(optionChoice(vsInside.w, vsInside.p.idx), 1, 'inside leverage -> out');
  assert.equal(optionChoice(vsOutside.w, vsOutside.p.idx), 0, 'outside leverage -> in');
  assert.ok(vsInside.p.y < Y0 - 3, 'and he really runs the out');
  assert.ok(vsOutside.p.y > Y0 + 3, 'and he really runs the in');
  for (const r of [vsInside, vsOutside]) {
    assert.ok(r.ev, 'the decision is logged');
    assert.equal(r.ev.actor, 'Z');
    assert.equal(r.ev.data.choice, r.opt.choice);
    assert.equal(typeof r.ev.data.prob, 'number');
    assert.equal(typeof r.ev.data.roll, 'number');
    assert.equal(r.opt.wrong, false);
    assert.equal(r.opt.read, r.opt.choice);
    assert.ok(r.ev.text.includes('option'));
    assert.equal(r.w.events.filter((e) => e.type === 'route_break').length, 1, 'one break: the chosen one');
  }
  assert.ok(vsInside.opt.lever > 0 && vsOutside.opt.lever < 0);
});

test('the option is decided late in the stem (not at the snap) and before the break', () => {
  const r = runInOut(+2);
  const decided = r.opt.tick * DT;
  const brk = r.p.brain.rr.breaks[0].tick * DT;
  assert.ok(decided > 0.5, `decided at ${decided.toFixed(2)} s`);
  assert.ok(decided < brk, 'before he plants');
  assert.ok(r.opt.delay > 0, 'on a picture older than his reaction time');
  // before the decision the planning helpers describe the default alternative; routeProgress says so
  const p = optionRunner(IN_OUT);
  const w = routeWorld([p], [defender({ x: LOS + 9, y: Y0 + 2 })]);
  for (let i = 0; i < 20; i++) tick(w);
  assert.equal(routeProgress(w, p.idx).decided, false);
  assert.equal(optionChoice(w, p.idx), -1);
  const a0 = projectRoutePosition(w, p.idx, 3, {}, 0);
  const a1 = projectRoutePosition(w, p.idx, 3, {}, 1);
  assert.ok(a0.y > Y0 + 2 && a1.y < Y0 - 2, 'the QB can project either alternative');
});

test('the read uses delayed perception: a defender who jumps sides at the last moment is read where he WAS', () => {
  const p = optionRunner(IN_OUT, { awr: 99, prc: 99, rea: 30 });
  const d = defender({ x: LOS + 9, y: Y0 + 2 });
  const w = routeWorld([p], [d]);
  let moved = false;
  for (let i = 0; i < 200 && !p.brain.rr.opt; i++) {
    tick(w, () => {
      // teleport the defender to the other side a couple of ticks before the decision distance
      if (!moved && p.x > LOS + 0.6) {
        d.y = Y0 - 2;
        moved = true;
      }
    });
  }
  assert.ok(moved && p.brain.rr.opt);
  // the true position says "outside" (-> in), but what he saw still says "inside" (-> out)
  assert.ok(d.y < Y0);
  assert.ok(p.brain.rr.opt.lever > 0, 'he acted on the old picture');
  assert.equal(p.brain.rr.opt.choice, 1);
});

test('sit vs zone: sits against a defender who stays in his zone, keeps running when a defender runs with him', () => {
  // zone: a hook defender standing in the middle
  const pz = optionRunner(SIT_RUN, {}, 'settle');
  const zoneDef = defender({ id: 'MIKE', pos: 'ILB', x: LOS + 5, y: Y0 + 12 });
  const wz = routeWorld([pz], [zoneDef]);
  trace(wz, pz, 4);
  assert.equal(optionChoice(wz, pz.idx), 0, 'zone -> sit');
  assert.equal(pz.brain.rr.opt.man, false);
  assert.ok(pz.y < Y0 + 12 && pz.speed < 1.5, `he sat down (y ${pz.y.toFixed(1)}, ${pz.speed.toFixed(1)} yd/s)`);

  // man: a defender trailing him step for step
  const pm = optionRunner(SIT_RUN, {}, 'continue');
  const manDef = defender({ id: 'NB', pos: 'CB', attrs: flatAttrs(85), x: LOS + 2.5, y: Y0 + 0.5 });
  const wm = routeWorld([pm], [manDef]);
  trace(wm, pm, 4, () => {
    manDef.intent.tx = pm.x + 1.5 + pm.vx * 0.3;
    manDef.intent.ty = pm.y + pm.vy * 0.3;
    manDef.intent.speed = manDef.d.maxSpeed;
    manDef.intent.mode = 'run';
  });
  assert.equal(optionChoice(wm, pm.idx), 1, 'man -> keep running');
  assert.equal(pm.brain.rr.opt.man, true);
  assert.ok(pm.y > Y0 + 14, `he kept running across (y ${pm.y.toFixed(1)})`);
});

test('wrong reads are seeded, attribute-driven and rare for a smart receiver', () => {
  let wrongSmart = 0;
  let wrongDull = 0;
  const N = 60;
  let probDull = 0;
  for (let seed = 1; seed <= N; seed++) {
    const smart = runInOut(+2, seed, { awr: 99, prc: 99 });
    const dull = runInOut(+2, seed, { awr: 5, prc: 5 });
    if (smart.opt.wrong) wrongSmart++;
    if (dull.opt.wrong) {
      wrongDull++;
      assert.notEqual(dull.opt.choice, dull.opt.read, 'a wrong read takes another alternative');
      assert.ok(dull.opt.roll < dull.opt.prob);
      assert.ok(dull.ev.text.includes('wrong read'));
    }
    probDull = dull.opt.prob;
    assert.ok(smart.opt.prob < 0.02);
  }
  assert.equal(wrongSmart, 0);
  assert.ok(probDull > 0.1 && probDull <= OPTION_ERR_MAX * 1.6 + 1e-9, `prob ${probDull}`);
  assert.ok(wrongDull >= 3 && wrongDull < N / 2, `${wrongDull} wrong reads in ${N}`);
  // same seed -> same decision
  const a = runInOut(+2, 7, { awr: 5, prc: 5 });
  const b = runInOut(+2, 7, { awr: 5, prc: 5 });
  assert.deepEqual(a.opt, b.opt);
});

test('exactly one draw per option route; plain routes draw nothing', () => {
  const r = runInOut(+2, 11);
  const fresh = routeWorld([], [], { seed: 11 });
  const s0 = fresh.rng.s;
  assert.notEqual(r.w.rng.s, s0);
  const p = receiver({ route: route([[10, 0], [10, 8]]), y: Y0 });
  const w = routeWorld([p], [defender({ x: LOS + 1, y: Y0 })], { seed: 11 });
  trace(w, p, 4);
  assert.equal(w.rng.s, s0, 'no draws on a plain route, press included');
});

test('expectedOption: the quarterback makes his OWN read, then sees the break; a wrong read is a miscommunication', () => {
  const p = optionRunner(IN_OUT, { awr: 99, prc: 99 });
  const d = defender({ x: LOS + 9, y: Y0 + 2 });
  const w = routeWorld([p], [d]);
  for (let i = 0; i < 30; i++) tick(w);
  const e = expectedOption(w, p.idx, {});
  assert.equal(e.alt, 1, 'the QB reads inside leverage too: he expects the out');
  assert.equal(e.seen, false);
  assert.equal(e.kind, 'in_or_out');
  const own = readOption(w, p.idx, p.idx, {}, 0);
  assert.equal(own.alt, 1);
  // force a wrong decision by the receiver: the QB still expects the right one until he sees the break
  while (!p.brain.rr.opt) tick(w);
  p.brain.rr.opt.choice = 0;
  p.brain.rr.alt = 0;
  p.brain.rr.wps = p.brain.rr.alts[0];
  assert.equal(expectedOption(w, p.idx, {}).alt, 1, 'miscommunication: QB expects out, receiver goes in');
  while (p.brain.rr.breaks.length === 0) tick(w);
  const seenAt = p.brain.rr.breaks[0].tick + reactionTicks(w.players[0]);
  while (w.tick < seenAt) {
    assert.equal(expectedOption(w, p.idx, {}).seen, false);
    tick(w);
  }
  const late = expectedOption(w, p.idx, {});
  assert.equal(late.seen, true);
  assert.equal(late.alt, 0, 'once the break is visible he knows');
  assert.equal(expectedOption(w, 0, {}), null, 'null for a player without an option route');
});

// ---------------------------------------------------------------------------------------------------------------------
// After the route
// ---------------------------------------------------------------------------------------------------------------------

function runAfter(afterEnd, defs = [], seconds = 5) {
  const p = receiver({ attrs: flatAttrs(75), route: route([[6, 0, 'sharp'], [6, 6]], { afterEnd }), y: Y0 });
  const w = routeWorld([p], defs);
  const tr = trace(w, p, seconds);
  return { p, w, tr };
}

test('afterEnd continue: he keeps running on the final heading (and stops short of the sideline, in bounds)', () => {
  const r = runAfter('continue', [], 3);
  assert.ok(r.p.y > Y0 + 9, 'well past the last point');
  assert.ok(Math.abs(r.p.x - (LOS - 0.5 + 6)) < 0.6, 'still on the line of the last leg');
  assert.equal(r.p.state, 'route');
  const long = runAfter('continue', [], 9);
  assert.ok(long.p.y < 53.3 && long.p.y > 45, `pulled up in bounds (y ${long.p.y.toFixed(1)})`);
  assert.ok(long.p.speed < 0.5);
});

test('afterEnd stop: he stops on the last point and faces the quarterback', () => {
  const r = runAfter('stop');
  assert.ok(Math.hypot(r.p.x - (LOS + 5.5), r.p.y - (Y0 + 6)) < 0.5);
  assert.ok(r.p.speed < 0.2);
  assert.equal(r.p.state, 'settle');
  const q = r.w.players[0];
  const want = Math.atan2(q.y - r.p.y, q.x - r.p.x);
  let dh = Math.abs(r.p.heading - want);
  if (dh > Math.PI) dh = 2 * Math.PI - dh;
  assert.ok(dh < 0.5, 'turned back to the quarterback');
});

test('afterEnd settle: with nobody near he sits on the spot; a nearby zone defender pushes him to open grass, within the drift limit', () => {
  const alone = runAfter('settle');
  const endX = LOS + 5.5;
  const endY = Y0 + 6;
  assert.ok(Math.hypot(alone.p.x - endX, alone.p.y - endY) < 0.6);
  assert.equal(alone.p.state, 'settle');

  const above = runAfter('settle', [defender({ x: endX + 1, y: endY + 2.5 })]); // defender to his left (+y)
  const below = runAfter('settle', [defender({ x: endX + 1, y: endY - 2.5 })]);
  assert.ok(above.p.y < endY - 1, `drifted away from the defender (y ${above.p.y.toFixed(1)} vs ${endY})`);
  assert.ok(below.p.y > endY + 1, `drifted the other way (y ${below.p.y.toFixed(1)})`);
  for (const r of [above, below]) {
    assert.ok(Math.hypot(r.p.x - endX, r.p.y - endY) <= SETTLE_MAX_DRIFT + 0.4, 'never farther than the drift limit');
    assert.ok(r.p.speed < 1, 'and he sits down again');
  }
  const far = runAfter('settle', [defender({ x: endX + 9, y: endY })]);
  assert.ok(Math.hypot(far.p.x - endX, far.p.y - endY) < 0.6, 'a defender outside the radius does not move him');
});

test('afterEnd block: he turns into a blocker and gets in front of the nearest defender', () => {
  const d = defender({ x: LOS + 9, y: Y0 + 8 });
  const r = runAfter('block', [d]);
  assert.equal(r.p.state, 'block');
  assert.ok(Math.hypot(r.p.x - d.x, r.p.y - d.y) < 2.2, 'he closed on the defender');
  const nobody = runAfter('block');
  assert.equal(nobody.p.state, 'block');
  assert.ok(nobody.p.speed < 0.5);
});

// ---------------------------------------------------------------------------------------------------------------------
// Scramble drill
// ---------------------------------------------------------------------------------------------------------------------

test('scramble drill: after his own reaction the deep receiver comes back, the shallow one runs with the quarterback', () => {
  const deep = receiver({ id: 'X', attrs: flatAttrs(80), route: route([[40, 0]]), y: 44 });
  const shallow = receiver({ id: 'H', attrs: flatAttrs(80), route: route([[3, 0, 'sharp'], [3, -12]], { afterEnd: 'settle' }), y: 34 });
  const w = routeWorld([deep, shallow]);
  const qb = w.players[0];
  for (let i = 0; i < 170; i++) tick(w); // 2.8 s: the go is ~20 yd deep, the shallow has sat down
  assert.ok(deep.x - LOS > 16);
  const deepX = deep.x;
  const shallowY = shallow.y;
  w.qb.scramble = true;
  const t0 = w.tick;
  let noticedDeep = -1;
  for (let i = 0; i < 150; i++) {
    tick(w, () => {
      // the quarterback rolls to his right (-y)
      qb.intent.tx = qb.x;
      qb.intent.ty = 4;
      qb.intent.speed = 6;
      qb.intent.mode = 'run';
    });
    if (noticedDeep < 0 && deep.state === 'scramble_drill') noticedDeep = w.tick - t0;
  }
  assert.ok(noticedDeep >= reactionTicks(deep), `he needs his reaction time first (${noticedDeep} ticks)`);
  assert.ok(noticedDeep < 60);
  assert.ok(deep.x < deepX + 3.5, `the deep route stopped climbing (${deepX.toFixed(1)} -> ${deep.x.toFixed(1)})`);
  assert.ok(deep.x < deepX + 3.5 - 2 || deep.speed < 2, 'and came back / settled');
  assert.ok(deep.y < 44 - 1.5, 'working toward the side the quarterback rolled to');
  assert.ok(shallow.y < shallowY - 3, `the shallow receiver ran with the quarterback (${shallowY.toFixed(1)} -> ${shallow.y.toFixed(1)})`);
  assert.equal(shallow.state, 'scramble_drill');
  assert.equal(deep.brain.rr.phase, 'scramble');
});

test('scramble drill: once the quarterback crosses the line the receivers block for him', () => {
  const p = receiver({ attrs: flatAttrs(80), route: route([[12, 0]], { afterEnd: 'stop' }), y: 20 });
  const d = defender({ x: LOS + 8, y: 24 });
  const w = routeWorld([p], [d]);
  for (let i = 0; i < 120; i++) tick(w);
  w.qb.scramble = true;
  const qb = w.players[0];
  for (let i = 0; i < 180; i++) {
    tick(w, () => {
      qb.intent.tx = LOS + 20;
      qb.intent.ty = BALL_Y;
      qb.intent.speed = 7;
      qb.intent.mode = 'run';
    });
  }
  assert.ok(qb.x > LOS + 1);
  assert.equal(p.state, 'block');
});

// ---------------------------------------------------------------------------------------------------------------------
// The ball in the air
// ---------------------------------------------------------------------------------------------------------------------

// Put the ball in the air by hand (state 'air' + flight state) and fly it with the real flight physics.
function launch(w, vx, vy, vz) {
  const q = w.players[0];
  const b = w.ball;
  b.state = 'air';
  b.carrier = -1;
  b.x = q.x;
  b.y = q.y;
  b.z = 2;
  b.vx = vx;
  b.vy = vy;
  b.vz = vz;
  b.throw = { tick: w.tick, targetIdx: -1 };
  w.phase = 'ball_in_air';
  const land = predictLanding({ x: b.x, y: b.y, z: b.z, vx, vy, vz }, w.P, 1.4, { x: 0, y: 0, t: 0 });
  return { x: land.x, y: land.y, t: land.t, tick: w.tick + Math.round(land.t / DT) };
}

function fly(w) {
  if (w.ball.state === 'air' && w.ball.z > 0) stepFlight(w.ball, w.P, 0, 0, DT);
}

// Aim the hand-thrown ball so it comes down at (tx, ty) after about `T` seconds (iterating on the real flight model).
function launchAt(w, tx, ty, T) {
  const q = w.players[0];
  let vx = (tx - q.x) / T;
  let vy = (ty - q.y) / T;
  let vz = (1.4 - 2) / T + 0.5 * w.P.gravity * T;
  const out = { x: 0, y: 0, t: 0 };
  for (let k = 0; k < 25; k++) {
    predictLanding({ x: q.x, y: q.y, z: 2, vx, vy, vz }, w.P, 1.4, out);
    vx += (tx - out.x) / T * 0.8;
    vy += (ty - out.y) / T * 0.8;
  }
  return launch(w, vx, vy, vz);
}

test('ball in the air: the receiver it comes down to reacts after his own delay, attacks the catch point and is there on time', () => {
  const p = receiver({ attrs: flatAttrs(80), route: route([[10, 0, 'sharp'], [10, 25]]), y: Y0 }); // a dig
  const other = receiver({ id: 'X', attrs: flatAttrs(80), route: route([[40, 0]]), y: 48 }); // a go on the far side
  const w = routeWorld([p, other]);
  for (let i = 0; i < 135; i++) tick(w); // 2.25 s: he is out of the break, running across
  assert.ok(p.y > Y0 + 1);
  // lead him: 1.0 s of flight to a point ahead of him, a little deeper than his line
  const proj = projectRoutePosition(w, p.idx, 1.0, {});
  const land = launchAt(w, proj.x + 1.5, proj.y - 1.0, 1.0);
  assert.ok(Math.hypot(land.x - (proj.x + 1.5), land.y - (proj.y - 1.0)) < 0.5, 'the test throw lands where intended');
  const t0 = w.tick;
  let trackTick = -1;
  while (w.tick < land.tick) {
    tick(w, fly);
    if (trackTick < 0 && p.state === 'track_ball') trackTick = w.tick - t0;
    assert.notEqual(other.state, 'track_ball', 'the far receiver keeps running his route');
  }
  assert.ok(trackTick >= reactionTicks(p), `he sees the ball only after his reaction time (${trackTick} ticks, reaction ${reactionTicks(p)})`);
  assert.ok(trackTick <= reactionTicks(p) + 3);
  const miss = Math.hypot(p.x - land.x, p.y - land.y);
  assert.ok(miss < 1.0, `he is at the catch point when the ball arrives (${miss.toFixed(2)} yd off)`);
  assert.equal(p.brain.rr.tracking, true);
  assert.equal(p.brain.rr.phase, 'track');
  assert.ok(other.x > LOS + 15, 'the other route went on');
});

test('ball in the air: he works back to an underthrown ball instead of running on', () => {
  const p = receiver({ attrs: flatAttrs(80), route: route([[45, 0]]), y: Y0 }); // a go
  const w = routeWorld([p]);
  for (let i = 0; i < 150; i++) tick(w); // 2.5 s
  const depthAtThrow = p.x;
  assert.ok(depthAtThrow > LOS + 14);
  // underthrown: it comes down 4 yd beyond where he is NOW, 2.2 s from now (on his route he would be ~20 yd past it)
  const land = launchAt(w, depthAtThrow + 4, Y0 + 0.5, 2.2);
  let maxX = p.x;
  while (w.tick < land.tick) {
    tick(w, fly);
    if (p.x > maxX) maxX = p.x;
  }
  assert.ok(maxX - depthAtThrow < 9.5, `he put the brakes on (ran ${(maxX - depthAtThrow).toFixed(1)} yd past the throw point at most)`);
  const miss = Math.hypot(p.x - land.x, p.y - land.y);
  assert.ok(miss < 1.6, `and came back to the ball (${miss.toFixed(2)} yd off)`);
  assert.ok(p.x < maxX - 0.5 || miss < 0.6, 'moving back toward the line of scrimmage');
});

test('ball in the air: speed control - an early receiver does not overrun the spot; a ball out of reach is not chased', () => {
  const p = receiver({ attrs: flatAttrs(80), route: route([[30, 0]]), y: Y0 });
  const w = routeWorld([p]);
  for (let i = 0; i < 90; i++) tick(w);
  // a high lob that comes down 8 yd ahead of him after 3.4 s: he would be there in under a second
  const land = launchAt(w, p.x + 8, Y0, 3.4);
  let over = 0;
  while (w.tick < land.tick) {
    tick(w, fly);
    over = Math.max(over, p.x - land.x);
  }
  assert.ok(over < 1.0, `he does not run past the catch point (${over.toFixed(2)} yd)`);
  assert.ok(Math.hypot(p.x - land.x, p.y - land.y) < 0.8);
  assert.ok(p.speed < 3, 'waiting under it');

  const p2 = receiver({ attrs: flatAttrs(80), route: route([[30, 0]]), y: Y0 });
  const w2 = routeWorld([p2]);
  for (let i = 0; i < 90; i++) tick(w2);
  const land2 = launchAt(w2, LOS + 12, 45, 1.2); // the other side of the field
  while (w2.tick < land2.tick) {
    tick(w2, fly);
    assert.notEqual(p2.state, 'track_ball');
  }
  assert.ok(p2.x > LOS + 16, 'he ran on');
});

test('after a teammate\'s catch every route runner becomes a blocker or trails the play', () => {
  const a = receiver({ id: 'Z', attrs: flatAttrs(80), route: route([[12, 0], [12, 10]]), y: Y0 });
  const b = receiver({ id: 'X', attrs: flatAttrs(80), route: route([[25, 0]]), y: 22 });
  const d = defender({ id: 'FS', pos: 'S', x: LOS + 16, y: 16 });
  const w = routeWorld([a, b], [d]);
  for (let i = 0; i < 150; i++) tick(w);
  w.phase = 'after_catch';
  w.ball.state = 'held';
  w.ball.carrier = a.idx;
  const ax = a.x;
  const ay = a.y;
  for (let i = 0; i < 150; i++) tick(w); // he has to pull up from a dead run and come back
  assert.equal(b.state, 'block');
  assert.equal(b.brain.rr.phase, 'block');
  assert.equal(b.brain.rr.blk, d.idx, 'he picked the defender nearest the runner');
  assert.ok(Math.hypot(b.x - d.x, b.y - d.y) < 2.5, 'and went to him');
  // the carrier himself is not ours any more: the route brain leaves his intent alone (he coasts on his last one)
  assert.ok(Number.isFinite(a.x) && (a.x !== ax || a.y !== ay || a.speed === 0));
  assert.notEqual(a.state, 'block');
});
