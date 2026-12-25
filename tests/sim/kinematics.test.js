import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DT, FIELD } from '../../src/core/constants.js';
import {
  integrate, setIntent, arriveIntent, stopIntent, pushPlayer, applyImpulse,
  maxCornerSpeed, brakingDistance, timeToReach, arriveSpeed,
  driveAccel, accelAtSpeed, lateralGripAt, turnRateAt, modeSpeedCap,
  MAX_PUSH_PER_CALL, MAX_SEPARATION_PER_TICK, OUT_OF_BOUNDS_MARGIN, INTENT_FIELD_INSET,
} from '../../src/sim/kinematics.js';
import { makePlayer, ratedPlayer, makeWorld, makeFullWorld, allFinite } from './helpers.js';

/** Simulated time (s) to cover `yards` from a standing start, interpolated inside the finishing tick. */
function dashTime(player, yards = 40) {
  player.x = 10;
  player.y = 26;
  player.heading = 0;
  const w = makeWorld([player]);
  let ticks = 0;
  while (player.x < 10 + yards && ticks < 3000) {
    setIntent(player, 115, 26, 99, 'run');
    integrate(w);
    ticks++;
  }
  return ticks * DT - (player.x - (10 + yards)) / player.speed;
}

/** Run the player to full speed along +x, then return the world. */
function atFullSpeed(player) {
  player.x = 20;
  player.y = 10;
  player.heading = 0;
  const w = makeWorld([player]);
  for (let i = 0; i < 360; i++) {
    setIntent(player, 110, 10, 99, 'run');
    integrate(w);
  }
  return w;
}

/** From full speed along +x, order a 90-degree turn to a point `side` yards to the left. */
function ninetyTurn(player, side) {
  const w = atFullSpeed(player);
  const x0 = player.x;
  const y0 = player.y;
  const v0 = player.speed;
  const out = { v0, overshoot: 0, minSpeed: v0, ticks: 0, headingAfter6: 0, reached: false };
  for (let t = 1; t <= 1200; t++) {
    setIntent(player, x0, y0 + side, 99, 'run');
    integrate(w);
    out.overshoot = Math.max(out.overshoot, player.x - x0);
    out.minSpeed = Math.min(out.minSpeed, player.speed);
    if (t === 6) out.headingAfter6 = Math.atan2(player.vy, player.vx);
    if (Math.hypot(player.x - x0, player.y - (y0 + side)) < 0.5) {
      out.ticks = t;
      out.reached = true;
      break;
    }
  }
  return out;
}

test('40-yard dash: 99 speed / 99 acceleration runs about 4.25-4.35 s', () => {
  const t = dashTime(ratedPlayer(50, { spd: 99, acc: 99 }));
  assert.ok(t >= 4.25 && t <= 4.35, `forty = ${t}`);
});

test('40-yard dash: 50 speed / 50 acceleration runs about 5.0-5.2 s', () => {
  const t = dashTime(ratedPlayer(50));
  assert.ok(t >= 5.0 && t <= 5.2, `forty = ${t}`);
});

test('40-yard dash is strictly faster with more speed and with more acceleration', () => {
  let prev = Infinity;
  for (const spd of [10, 30, 50, 70, 90, 99]) {
    const t = dashTime(ratedPlayer(50, { spd }));
    assert.ok(t < prev - 0.02, `spd ${spd}: ${t} vs ${prev}`);
    prev = t;
  }
  prev = Infinity;
  for (const acc of [10, 30, 50, 70, 90, 99]) {
    const t = dashTime(ratedPlayer(50, { acc }));
    assert.ok(t < prev - 0.01, `acc ${acc}: ${t} vs ${prev}`);
    prev = t;
  }
});

test('acceleration falls away as speed approaches top speed and top speed is never exceeded', () => {
  const p = ratedPlayer(50);
  p.x = 10;
  const w = makeWorld([p]);
  let prevGain = Infinity;
  let prevSpeed = 0;
  for (let i = 0; i < 400; i++) {
    setIntent(p, 115, 26, 99, 'run');
    integrate(w);
    const gain = p.speed - prevSpeed;
    assert.ok(gain <= prevGain + 1e-12, 'speed gain per tick must not grow');
    assert.ok(p.speed <= p.d.maxSpeed + 1e-9);
    prevGain = gain;
    prevSpeed = p.speed;
  }
  assert.ok(p.speed > 0.99 * p.d.maxSpeed);
  // 10-yard split of a 50/50 player is plausible (roughly 1.7-2.0 s)
  const split = dashTime(ratedPlayer(50), 10);
  assert.ok(split > 1.6 && split < 2.0, `10-yard split ${split}`);
});

test('intent speed is honoured below top speed', () => {
  const p = ratedPlayer(50);
  const w = makeWorld([p]);
  for (let i = 0; i < 240; i++) {
    setIntent(p, 110, 26, 4, 'run');
    integrate(w);
  }
  assert.ok(Math.abs(p.speed - 4) < 1e-9);
  assert.ok(Math.abs(p.heading) < 1e-9);
});

test('a full-speed player cannot turn 90 degrees instantly', () => {
  const p = ratedPlayer(50);
  const r = ninetyTurn(p, 6);
  assert.ok(r.reached);
  // one tenth of a second after the order he is still travelling mostly in the old direction
  assert.ok(Math.abs(r.headingAfter6) < 0.35, `heading after 0.1 s = ${r.headingAfter6}`);
  // he is carried well past the turn point before coming back to the new line, and had to slow down to do it
  assert.ok(r.overshoot > 1.5, `overshoot ${r.overshoot}`);
  assert.ok(r.minSpeed < 0.8 * r.v0, `min speed ${r.minSpeed} of ${r.v0}`);
});

test('turn rate at sprint speed equals lateralAccel / speed (wide arc when the target is far)', () => {
  const p = ratedPlayer(50);
  const w = atFullSpeed(p);
  const v = p.speed;
  const x0 = p.x;
  const before = Math.atan2(p.vy, p.vx);
  setIntent(p, x0 + 30, p.y + 30, 99, 'run'); // 45 degrees off, far away: arc at speed
  integrate(w);
  const turned = Math.atan2(p.vy, p.vx) - before;
  assert.ok(Math.abs(turned - (p.d.lateralAccel / v) * DT) < 1e-9);
  assert.ok(Math.abs(turnRateAt(p, v) - p.d.lateralAccel / v) < 1e-12);
  // radius of that arc is v^2 / lateralAccel: more than 10 yards for an average athlete at full speed
  assert.ok((v * v) / p.d.lateralAccel > 10);
});

test('higher agility / change of direction turns tighter and sooner (speed held equal)', () => {
  for (const side of [5, 15, 40]) {
    const lo = ninetyTurn(ratedPlayer(50, { agi: 15, cod: 15 }), side);
    const mid = ninetyTurn(ratedPlayer(50, { agi: 50, cod: 50 }), side);
    const hi = ninetyTurn(ratedPlayer(50, { agi: 95, cod: 95 }), side);
    assert.ok(lo.reached && mid.reached && hi.reached);
    assert.ok(lo.overshoot > mid.overshoot + 0.2 && mid.overshoot > hi.overshoot + 0.2,
      `side ${side}: overshoot ${lo.overshoot} ${mid.overshoot} ${hi.overshoot}`);
    assert.ok(lo.ticks > mid.ticks && mid.ticks > hi.ticks, `side ${side}: ticks ${lo.ticks} ${mid.ticks} ${hi.ticks}`);
  }
});

test('agi and cod each improve turning on their own', () => {
  const base = ninetyTurn(ratedPlayer(50), 8);
  const agi = ninetyTurn(ratedPlayer(50, { agi: 95 }), 8);
  const cod = ninetyTurn(ratedPlayer(50, { cod: 95 }), 8);
  assert.ok(agi.ticks < base.ticks && agi.overshoot < base.overshoot);
  assert.ok(cod.ticks < base.ticks && cod.overshoot < base.overshoot);
});

test('a reversal is slower than a straight run of the same length', () => {
  const p = ratedPlayer(50);
  const w = atFullSpeed(p);
  const x0 = p.x;
  let ticks = 0;
  while (p.x > x0 - 10 && ticks < 2000) {
    setIntent(p, x0 - 30, p.y, 99, 'run');
    integrate(w);
    ticks++;
  }
  const straight = timeToReach(p, p.d.maxSpeed, 10);
  assert.ok(ticks * DT > straight + 1.0, `reversal ${ticks * DT} vs straight ${straight}`);
  assert.ok(allFinite(p));
});

test('backpedal and shuffle are slower than a sprint and keep the body facing the face point', () => {
  const run = ratedPlayer(50);
  const bp = ratedPlayer(50);
  const sh = ratedPlayer(50);
  for (const p of [run, bp, sh]) {
    p.x = 40;
    p.y = 26;
    p.heading = Math.PI; // a defender facing the offense
  }
  const w = makeWorld([run]);
  const wb = makeWorld([bp]);
  const ws = makeWorld([sh]);
  for (let i = 0; i < 300; i++) {
    setIntent(run, 100, 26, 99, 'run');
    setIntent(bp, 100, 26, 99, 'backpedal', 0, 26);
    setIntent(sh, 40, 100, 99, 'shuffle', 0, sh.y);
    integrate(w);
    integrate(wb);
    integrate(ws);
  }
  assert.ok(Math.abs(bp.speed - bp.d.maxSpeed * bp.d.backpedalSpeedFrac) < 1e-9);
  assert.ok(Math.abs(sh.speed - sh.d.maxSpeed * sh.d.shuffleSpeedFrac) < 1e-9);
  assert.ok(bp.speed < 0.8 * run.speed && sh.speed < 0.8 * run.speed);
  assert.equal(modeSpeedCap(bp, 'backpedal'), bp.d.maxSpeed * bp.d.backpedalSpeedFrac);
  // moving +x while still facing -x
  assert.ok(bp.vx > 0 && Math.abs(Math.abs(bp.heading) - Math.PI) < 1e-6);
  assert.ok(sh.vy > 0 && Math.abs(Math.abs(sh.heading) - Math.PI) < 1e-2);
  // better agility backpedals faster
  const quick = ratedPlayer(50, { agi: 95 });
  assert.ok(modeSpeedCap(quick, 'backpedal') > modeSpeedCap(bp, 'backpedal'));
});

test('turning out of a backpedal into a run takes a hip turn: speed rises only as the body comes round', () => {
  const p = ratedPlayer(50);
  p.x = 40;
  p.heading = Math.PI;
  const w = makeWorld([p]);
  for (let i = 0; i < 200; i++) {
    setIntent(p, 100, 26, 99, 'backpedal', 0, 26);
    integrate(w);
  }
  const bpSpeed = p.speed;
  setIntent(p, 100, 26, 99, 'run');
  integrate(w);
  assert.ok(Math.abs(Math.abs(p.heading) - Math.PI) > 0.05, 'body has started to turn');
  assert.ok(p.speed < bpSpeed + 0.3, 'no instant sprint');
  for (let i = 0; i < 180; i++) {
    setIntent(p, 100, 26, 99, 'run');
    integrate(w);
  }
  assert.ok(Math.abs(p.heading) < 1e-6);
  assert.ok(p.speed > 0.95 * p.d.maxSpeed);
});

test('braking is limited by decel and matches brakingDistance', () => {
  const p = ratedPlayer(50);
  const w = atFullSpeed(p);
  const v0 = p.speed;
  const x0 = p.x;
  let ticks = 0;
  while (p.speed > 0 && ticks < 600) {
    stopIntent(p);
    const before = p.speed;
    integrate(w);
    assert.ok(before - p.speed <= p.d.decel * DT + 1e-9);
    ticks++;
  }
  const travelled = p.x - x0;
  const predicted = brakingDistance(p, v0, 0);
  assert.ok(Math.abs(travelled - predicted) < 0.1, `${travelled} vs ${predicted}`);
  assert.ok(Math.abs(ticks * DT - v0 / p.d.decel) < 2 * DT);
  assert.equal(p.speed, 0);
  // helper properties
  assert.equal(brakingDistance(p, 3, 5), 0);
  assert.equal(brakingDistance(p, 0, 0), 0);
  assert.ok(brakingDistance(p, 8, 4) < brakingDistance(p, 8, 0));
  const strong = ratedPlayer(50, { agi: 95, cod: 95, str: 95 });
  assert.ok(brakingDistance(strong, 8, 0) < brakingDistance(p, 8, 0));
});

test('arrive intent stops on the target without overshoot or oscillation', () => {
  for (const dist of [0.2, 1, 4, 12, 30]) {
    for (const startHeading of [0, Math.PI / 2, Math.PI]) {
      const p = ratedPlayer(50);
      p.x = 30;
      p.y = 20;
      p.heading = startHeading;
      const w = makeWorld([p]);
      let stoppedAt = -1;
      let maxPast = -Infinity;
      for (let t = 0; t < 900; t++) {
        arriveIntent(p, 30 + dist, 20, 99, 'run');
        integrate(w);
        if (startHeading === 0) maxPast = Math.max(maxPast, p.x - (30 + dist));
        if (stoppedAt < 0 && p.speed === 0 && Math.hypot(p.x - 30 - dist, p.y - 20) < 0.03) stoppedAt = t;
        if (stoppedAt >= 0) assert.equal(p.speed, 0, 'stays stopped once arrived');
      }
      assert.ok(stoppedAt >= 0, `dist ${dist} heading ${startHeading}: never settled (${p.x}, ${p.y}, ${p.speed})`);
      if (startHeading === 0) assert.ok(maxPast < 0.02, `dist ${dist}: overshoot ${maxPast}`);
    }
  }
});

test('following arriveSpeed() hits a point at the requested speed', () => {
  const p = ratedPlayer(50);
  p.x = 20;
  p.y = 20;
  const w = makeWorld([p]);
  const cutX = 35;
  const cutSpeed = maxCornerSpeed(p, Math.PI / 2);
  let speedAtCut = -1;
  for (let t = 0; t < 600 && speedAtCut < 0; t++) {
    const remaining = cutX - p.x;
    setIntent(p, cutX + 5, 20, arriveSpeed(p, remaining, cutSpeed), 'run');
    integrate(w);
    if (p.x >= cutX) speedAtCut = p.speed;
  }
  assert.ok(Math.abs(speedAtCut - cutSpeed) < 0.25, `${speedAtCut} vs ${cutSpeed}`);
  assert.equal(arriveSpeed(p, 0, 0), 0);
  assert.equal(arriveSpeed(p, 0, 3), 3);
  assert.equal(arriveSpeed(p, 1000, 0), p.d.maxSpeed);
  assert.ok(arriveSpeed(p, 2, 0) < arriveSpeed(p, 4, 0));
});

test('maxCornerSpeed: sharper cuts are slower, better cod/agi and route running are faster', () => {
  const p = ratedPlayer(50);
  let prev = Infinity;
  for (const deg of [0, 20, 45, 70, 90, 120, 150, 180]) {
    const v = maxCornerSpeed(p, (deg * Math.PI) / 180);
    assert.ok(Number.isFinite(v) && v > 0 && v <= p.d.maxSpeed);
    assert.ok(v <= prev + 1e-9, `${deg} deg: ${v} > ${prev}`);
    prev = v;
  }
  assert.equal(maxCornerSpeed(p, 0), p.d.maxSpeed);
  assert.equal(maxCornerSpeed(p, -Math.PI / 2), maxCornerSpeed(p, Math.PI / 2));
  const v90 = maxCornerSpeed(p, Math.PI / 2);
  assert.ok(v90 > 0.25 * p.d.maxSpeed && v90 < 0.6 * p.d.maxSpeed, `90-degree cut speed ${v90}`);
  assert.ok(maxCornerSpeed(ratedPlayer(50, { cod: 95 }), Math.PI / 2) > v90);
  assert.ok(maxCornerSpeed(ratedPlayer(50, { agi: 95 }), Math.PI / 2) > v90);
  assert.ok(maxCornerSpeed(ratedPlayer(50, { cod: 10, agi: 10 }), Math.PI / 2) < v90);
  // route-running skill matters for the matching depth class only
  const tech = ratedPlayer(50, { mrr: 99 });
  assert.ok(maxCornerSpeed(tech, Math.PI / 2, 'medium') > maxCornerSpeed(p, Math.PI / 2, 'medium'));
  assert.equal(maxCornerSpeed(tech, Math.PI / 2, 'short'), maxCornerSpeed(p, Math.PI / 2, 'short'));
});

test('a player who enters a 90-degree cut at maxCornerSpeed completes it within a few yards', () => {
  const p = ratedPlayer(50);
  p.x = 20;
  p.y = 20;
  const w = makeWorld([p]);
  const v = maxCornerSpeed(p, Math.PI / 2);
  for (let i = 0; i < 200; i++) {
    setIntent(p, 100, 20, v, 'run');
    integrate(w);
  }
  const x0 = p.x;
  let ticks = 0;
  while (Math.abs(Math.atan2(p.vy, p.vx) - Math.PI / 2) > 0.1 && ticks < 300) {
    setIntent(p, x0, 60, 99, 'run');
    integrate(w);
    ticks++;
  }
  assert.ok(ticks * DT < 0.75, `cut took ${ticks * DT} s`);
  assert.ok(p.x - x0 < 2.5, `drifted ${p.x - x0} yd through the cut`);
});

test('timeToReach agrees with the integrator and handles edge cases', () => {
  for (const r of [20, 50, 99]) {
    const p = ratedPlayer(r);
    const est = timeToReach(p, 0, 40);
    const sim = dashTime(ratedPlayer(r));
    assert.ok(Math.abs(est - sim) < 0.05, `rating ${r}: ${est} vs ${sim}`);
  }
  const p = ratedPlayer(50);
  assert.equal(timeToReach(p, 0, 0), 0);
  assert.equal(timeToReach(p, 5, -3), 0);
  assert.ok(timeToReach(p, 8, 10) < timeToReach(p, 0, 10));
  assert.ok(timeToReach(p, 0, 10) < timeToReach(p, 0, 20));
  assert.ok(Math.abs(timeToReach(p, p.d.maxSpeed, 43) - 43 / p.d.maxSpeed) < 1e-6);
  assert.ok(timeToReach(p, 0, 20, 4) > timeToReach(p, 0, 20));
  assert.ok(Number.isFinite(timeToReach(p, NaN, 10)));
  const frozen = ratedPlayer(50);
  frozen.d.maxSpeed = 0;
  assert.equal(timeToReach(frozen, 0, 10), Infinity);
});

test('capability helpers are consistent with the derived numbers', () => {
  const p = ratedPlayer(50);
  assert.ok(driveAccel(p) > 0);
  assert.equal(accelAtSpeed(p, 0), driveAccel(p));
  assert.equal(accelAtSpeed(p, p.d.maxSpeed), 0);
  assert.ok(accelAtSpeed(p, 4) < accelAtSpeed(p, 2));
  assert.equal(lateralGripAt(p, p.d.maxSpeed), p.d.lateralAccel);
  assert.ok(lateralGripAt(p, 1) > p.d.lateralAccel);
  assert.equal(turnRateAt(p, 0), p.d.maxTurnRate);
  assert.ok(driveAccel(ratedPlayer(50, { acc: 90 })) > driveAccel(p));
});

test('no NaN at zero speed, zero distance, missing or garbage intents', () => {
  const a = ratedPlayer(50);
  const b = ratedPlayer(50);
  const c = ratedPlayer(50);
  const e = ratedPlayer(50);
  b.x = 50;
  c.x = 60;
  e.x = 70;
  const w = makeWorld([a, b, c, e]);
  setIntent(a, a.x, a.y, 99, 'run'); // zero distance at zero speed
  b.intent = null; // no intent at all
  c.intent = { tx: NaN, ty: undefined, speed: Infinity, mode: 'warp' };
  setIntent(e, e.x, e.y, 0, 'backpedal', e.x, e.y); // facing its own position
  for (let i = 0; i < 30; i++) integrate(w);
  for (const p of [a, b, c, e]) {
    assert.ok(allFinite(p));
    assert.equal(p.speed, 0);
  }
  assert.equal(a.x, 30);
  assert.equal(brakingDistance(a, NaN, NaN), 0);
  assert.equal(arriveSpeed(a, NaN, NaN), 0);
  assert.ok(Number.isFinite(maxCornerSpeed(a, NaN)));
  // garbage velocity / heading are sanitized
  a.vx = NaN;
  a.heading = NaN;
  setIntent(a, 80, 26, 99, 'run');
  integrate(w);
  assert.ok(allFinite(a));
});

test('standing players turn to face the face point at a limited rate', () => {
  const p = ratedPlayer(50);
  const w = makeWorld([p]);
  stopIntent(p, p.x, p.y + 10);
  integrate(w);
  assert.ok(Math.abs(p.heading - p.d.maxTurnRate * DT) < 1e-9);
  for (let i = 0; i < 60; i++) integrate(w);
  assert.ok(Math.abs(p.heading - Math.PI / 2) < 1e-9);
  assert.equal(p.x, 30);
});

test('engaged players propel themselves much less; stunned and down players not at all', () => {
  const free = ratedPlayer(50);
  const eng = ratedPlayer(50);
  const stunned = ratedPlayer(50);
  const down = ratedPlayer(50);
  eng.y = 10;
  stunned.y = 40;
  down.y = 48;
  const blocker = ratedPlayer(50);
  blocker.x = 90;
  blocker.y = 2;
  const w = makeWorld([free, eng, stunned, down, blocker]);
  eng.engagedWith = 4;
  stunned.stun = 0.5;
  down.state = 'down';
  for (let i = 0; i < 20; i++) {
    for (const p of [free, eng, stunned, down]) setIntent(p, 100, p.y, 99, 'run');
    integrate(w);
  }
  assert.ok(eng.speed > 0 && eng.speed < 0.6 * free.speed);
  assert.equal(stunned.speed, 0);
  assert.equal(stunned.x, 30);
  assert.ok(Math.abs(stunned.stun - (0.5 - 20 * DT)) < 1e-9);
  assert.equal(down.speed, 0);
  // the stun runs out, then he moves again
  for (let i = 0; i < 30; i++) {
    setIntent(stunned, 100, stunned.y, 99, 'run');
    integrate(w);
  }
  assert.equal(stunned.stun, 0);
  assert.ok(stunned.speed > 0);
  // engaged top speed is capped well below free top speed
  for (let i = 0; i < 400; i++) {
    setIntent(eng, 100, eng.y, 99, 'run');
    integrate(w);
  }
  assert.ok(eng.speed <= 0.45 * eng.d.maxSpeed + 1e-9);
});

test('a stunned or downed runner bleeds momentum instead of stopping dead', () => {
  const p = ratedPlayer(50);
  const w = atFullSpeed(p);
  const v0 = p.speed;
  p.stun = 0.2;
  integrate(w);
  assert.ok(p.speed < v0 && p.speed > v0 - p.d.decel * DT);
  p.stun = 0;
  p.state = 'down';
  const x0 = p.x;
  for (let i = 0; i < 120; i++) integrate(w);
  assert.equal(p.speed, 0);
  assert.ok(p.x > x0 + 0.5);
});

test('pushPlayer displaces without teleporting; applyImpulse adds bounded momentum', () => {
  const p = ratedPlayer(50);
  const w = makeWorld([p]);
  assert.ok(Math.abs(pushPlayer(w, 0, 0.1, 0) - 0.1) < 1e-12);
  assert.ok(Math.abs(p.x - 30.1) < 1e-12);
  assert.equal(p.vx, 0);
  const applied = pushPlayer(w, 0, 30, 40);
  assert.equal(applied, MAX_PUSH_PER_CALL);
  assert.ok(Math.abs(Math.hypot(p.x - 30.1, p.y - 26) - MAX_PUSH_PER_CALL) < 1e-9);
  assert.equal(pushPlayer(w, 0, 0, 0), 0);
  assert.equal(pushPlayer(w, 0, NaN, NaN), 0);
  assert.equal(pushPlayer(w, 99, 1, 1), 0);
  applyImpulse(w, 0, 0, -3);
  assert.equal(p.vy, -3);
  assert.equal(p.speed, 3);
  applyImpulse(w, 0, 500, 0);
  assert.ok(Math.abs(p.speed - 1.3 * p.d.maxSpeed) < 1e-9);
  // the integrator then bleeds the excess off
  stopIntent(p);
  for (let i = 0; i < 200; i++) integrate(w);
  assert.equal(p.speed, 0);
  assert.ok(allFinite(p));
});

test('body collisions separate overlapping players softly (no teleport) and without passing through', () => {
  const a = ratedPlayer(50);
  const b = ratedPlayer(50);
  a.x = 30;
  a.y = 26;
  b.x = 30.2;
  b.y = 26;
  const w = makeWorld([a, b]);
  const rr = a.d.bodyRadius + b.d.bodyRadius;
  let prevGap = 0.2;
  for (let i = 0; i < 120; i++) {
    stopIntent(a);
    stopIntent(b);
    const ax = a.x;
    const bx = b.x;
    integrate(w);
    assert.ok(Math.abs(a.x - ax) <= MAX_SEPARATION_PER_TICK + 1e-9);
    assert.ok(Math.abs(b.x - bx) <= MAX_SEPARATION_PER_TICK + 1e-9);
    const gap = b.x - a.x;
    assert.ok(gap >= prevGap - 1e-12);
    prevGap = gap;
  }
  assert.ok(prevGap > rr - 0.02, `gap ${prevGap} of ${rr}`);
  assert.ok(Math.abs((a.x + b.x) / 2 - 30.1) < 1e-9, 'equal masses give ground equally');

  // head-on runners do not swap places
  const c = ratedPlayer(50);
  const e = ratedPlayer(50);
  c.x = 30;
  e.x = 36;
  e.heading = Math.PI;
  const w2 = makeWorld([c, e]);
  for (let i = 0; i < 180; i++) {
    setIntent(c, 60, 26, 99, 'run');
    setIntent(e, 0, 26, 99, 'run');
    integrate(w2);
    assert.ok(c.x < e.x, 'bodies never pass through each other');
  }
  assert.ok(allFinite(c) && allFinite(e));
});

test('the heavier body gives less ground; engaged pairs are left to line play; presnap is untouched', () => {
  const light = makePlayer({ body: { weightLb: 180 } });
  const heavy = makePlayer({ body: { weightLb: 330 } });
  light.x = 30;
  heavy.x = 30.3;
  const w = makeWorld([light, heavy]);
  stopIntent(light);
  stopIntent(heavy);
  integrate(w);
  assert.ok(30 - light.x > heavy.x - 30.3 + 1e-6);

  const a = ratedPlayer(50);
  const b = ratedPlayer(50);
  b.x = 30.2;
  const w2 = makeWorld([a, b]);
  a.engagedWith = 1;
  b.engagedWith = 0;
  stopIntent(a);
  stopIntent(b);
  integrate(w2);
  assert.equal(a.x, 30);
  assert.equal(b.x, 30.2);

  // a free player is moved off an engaged one, who holds his ground
  const blocker = ratedPlayer(50);
  const other = ratedPlayer(50);
  const free = ratedPlayer(50);
  other.x = 60;
  free.x = 30.2;
  const w4 = makeWorld([blocker, other, free]);
  blocker.engagedWith = 1;
  other.engagedWith = 0;
  for (const p of [blocker, other, free]) stopIntent(p);
  integrate(w4);
  assert.equal(blocker.x, 30);
  assert.ok(free.x > 30.2);

  const c = ratedPlayer(50);
  const e = ratedPlayer(50);
  e.x = 30.2;
  const w3 = makeWorld([c, e], { phase: 'presnap' });
  stopIntent(c);
  stopIntent(e);
  integrate(w3);
  assert.equal(c.x, 30);
  assert.equal(e.x, 30.2);
});

test('collision resolution is deterministic, including exactly coincident players', () => {
  function run() {
    const w = makeFullWorld();
    // pile everybody toward one spot, two of them starting exactly on top of each other
    w.players[3].x = w.players[4].x = 33;
    w.players[3].y = w.players[4].y = 20;
    const trace = [];
    for (let t = 0; t < 240; t++) {
      for (const p of w.players) setIntent(p, 35, 26, 99, 'run');
      integrate(w);
      if (t % 20 === 0) for (const p of w.players) trace.push(p.x, p.y, p.vx, p.vy, p.heading);
    }
    for (const p of w.players) trace.push(p.x, p.y, p.vx, p.vy, p.heading, p.fatigue);
    return trace;
  }
  const one = run();
  const two = run();
  assert.equal(one.length, two.length);
  for (let i = 0; i < one.length; i++) {
    assert.ok(Number.isFinite(one[i]));
    assert.ok(Object.is(one[i], two[i]), `value ${i} differs`);
  }
  // the coincident pair was pulled apart
  const w = makeFullWorld();
  w.players[3].x = w.players[4].x = 33;
  w.players[3].y = w.players[4].y = 20;
  for (const p of w.players) stopIntent(p);
  for (let t = 0; t < 60; t++) integrate(w);
  assert.ok(Math.hypot(w.players[3].x - w.players[4].x, w.players[3].y - w.players[4].y) > 0.5);
});

test('players may leave the field but are clamped to a sane margin', () => {
  const p = ratedPlayer(50);
  p.x = 60;
  p.y = 2;
  p.heading = -Math.PI / 2;
  const w = makeWorld([p]);
  // nobody but the ball carrier steers at a spot off the field: the intent is pulled INTENT_FIELD_INSET inside
  for (let i = 0; i < 200; i++) {
    setIntent(p, 60, -50, 99, 'run');
    integrate(w);
    assert.equal(p.intent.ty, INTENT_FIELD_INSET);
  }
  assert.ok(p.y > -1.2, `a man running at the sideline stops at it (momentum only): y ${p.y}`);
  // the man with the ball decides for himself
  w.ball = { state: 'held', carrier: 0 };
  let wentOut = false;
  for (let i = 0; i < 300; i++) {
    setIntent(p, 60, -50, 99, 'run');
    integrate(w);
    if (p.y < 0) wentOut = true;
    assert.ok(p.y >= -OUT_OF_BOUNDS_MARGIN - 1e-12);
  }
  assert.ok(wentOut);
  assert.equal(p.y, -OUT_OF_BOUNDS_MARGIN);
  pushPlayer(w, 0, 0, -0.2);
  assert.equal(p.y, -OUT_OF_BOUNDS_MARGIN);
  p.x = FIELD.LENGTH + 50;
  integrate(w);
  assert.equal(p.x, FIELD.LENGTH + OUT_OF_BOUNDS_MARGIN);
  assert.ok(allFinite(p));
});

test('fatigue accumulates with sprinting, more slowly for high stamina, and stays small within a play', () => {
  function fatigueAfterSprint(sta, speed) {
    const p = ratedPlayer(50, { sta });
    p.x = 10;
    const w = makeWorld([p]);
    for (let i = 0; i < 360; i++) {
      setIntent(p, 115, 26, speed, 'run');
      integrate(w);
    }
    return p.fatigue;
  }
  const avg = fatigueAfterSprint(50, 99);
  const fit = fatigueAfterSprint(95, 99);
  const jog = fatigueAfterSprint(50, 3);
  assert.ok(avg > 0 && avg < 0.3, `fatigue ${avg}`);
  assert.ok(fit < avg);
  assert.ok(jog < 0.3 * avg);
  const idle = ratedPlayer(50);
  const w = makeWorld([idle]);
  stopIntent(idle);
  for (let i = 0; i < 60; i++) integrate(w);
  assert.equal(idle.fatigue, 0);
});

test('setIntent / stopIntent write the contract intent shape and reuse the object', () => {
  const p = ratedPlayer(50);
  const first = p.intent;
  const it = setIntent(p, 1, 2, 3, 'shuffle', 4, 5);
  assert.equal(it, first);
  assert.deepEqual({ ...it }, { tx: 1, ty: 2, speed: 3, mode: 'shuffle', faceX: 4, faceY: 5, arrive: false });
  setIntent(p, 1, 2, 3);
  assert.equal(p.intent.mode, 'run');
  assert.equal(p.intent.faceX, undefined);
  setIntent(p, 1, 2, 3, 'teleport');
  assert.equal(p.intent.mode, 'run');
  arriveIntent(p, 1, 2, 3, 'run');
  assert.equal(p.intent.arrive, true);
  stopIntent(p, 9, 9);
  assert.deepEqual({ ...p.intent }, { tx: p.x, ty: p.y, speed: 0, mode: 'stand', faceX: 9, faceY: 9, arrive: false });
  p.intent = null;
  setIntent(p, 7, 8, 9, 'run');
  assert.equal(p.intent.tx, 7);
  // JSON-serializable
  assert.doesNotThrow(() => JSON.stringify(p.intent));
});

test('integrate allocates nothing that changes the shape of players (same keys before and after)', () => {
  const w = makeFullWorld();
  const keys = w.players.map((p) => Object.keys(p).join(','));
  for (let t = 0; t < 30; t++) {
    for (const p of w.players) setIntent(p, 50, 26, 99, 'run');
    integrate(w);
  }
  w.players.forEach((p, i) => assert.equal(Object.keys(p).join(','), keys[i]));
});
