// ball.js - flight physics and the launch solver (SPEC section 8): every throw type lands on its aim point WITH drag,
// range follows throw power, trajectory shapes differ by type, the estimators agree with the integrator.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import { resolveParams } from '../../src/core/params.js';
import { makeAttrs, derive } from '../../src/core/attributes.js';
import {
  solveThrow, solveLaunch, stepFlight, flightTime, estimateFlightTime, maxRange, predictLanding, throwSpeed,
  THROW_TYPES, LOB_ANGLE, MAX_LAUNCH_ANGLE, CLEARANCE_MARGIN,
} from '../../src/sim/ball.js';

const P = resolveParams();
const TYPES = Object.keys(THROW_TYPES);

function qb(thp, params) {
  return derive({ attrs: makeAttrs('none', { thp }), body: { heightIn: 75, weightLb: 220, armIn: 32 } }, params || P);
}

// Fly a solved launch with the real integrator. Returns the closest 3D distance to the aim point, the height at a
// probe distance, the apex on the way to the target and the time of the closest pass.
function flySolution(sol, fromZ, params, probeDist, wx = 0, wy = 0) {
  const s = { x: 0, y: 0, z: fromZ, vx: sol.vx, vy: sol.vy, vz: sol.vz };
  let best = Infinity;
  let bestT = 0;
  let apex = fromZ;
  let probeZ = NaN;
  let t = 0;
  for (let i = 0; i < 1500 && s.z > 0; i++) {
    const px = s.x, py = s.y, pz = s.z;
    stepFlight(s, params, wx, wy, DT);
    t += DT;
    if (s.z > apex && Math.hypot(s.x, s.y) <= Math.hypot(sol.aimX, sol.aimY)) apex = s.z;
    for (let k = 0; k <= 8; k++) {
      const f = k / 8;
      const x = px + (s.x - px) * f, y = py + (s.y - py) * f, z = pz + (s.z - pz) * f;
      const d = Math.hypot(x - sol.aimX, y - sol.aimY, z - sol.aimZ);
      if (d < best) { best = d; bestT = t - DT + f * DT; }
    }
    const r0 = Math.hypot(px, py), r1 = Math.hypot(s.x, s.y);
    if (probeDist > 0 && r0 < probeDist && r1 >= probeDist) probeZ = pz + ((s.z - pz) * (probeDist - r0)) / (r1 - r0);
  }
  return { miss: best, t: bestT, apex, probeZ, landX: s.x, landY: s.y };
}

test('every throw type lands within 0.3 yd of its aim point with drag, at 5 / 15 / 30 / 45 yd', () => {
  const d = qb(99);
  for (const type of TYPES) {
    for (const dist of [5, 15, 30, 45]) {
      // off-axis so the yaw matters too
      const toX = dist * 0.8, toY = dist * 0.6;
      const sol = solveThrow(0, 0, 2.15, toX, toY, undefined, type, d, P, {});
      assert.equal(sol.inRange, true, `${type} ${dist} yd is inside a 99-power arm`);
      assert.equal(sol.aimZ, THROW_TYPES[type].aimZ);
      assert.ok(Math.abs(sol.dist - dist) < 1e-9);
      assert.ok(sol.speed <= d.throwVelMax + 1e-9, `${type}: no more pace than the arm has`);
      assert.ok(Math.abs(Math.hypot(sol.vx, sol.vy, sol.vz) - sol.speed) < 1e-9);
      const f = flySolution(sol, 2.15, P);
      assert.ok(f.miss < 0.3, `${type} at ${dist} yd misses the aim point by ${f.miss.toFixed(3)} yd`);
      assert.ok(Math.abs(f.t - sol.time) < 0.05, `${type} ${dist}: reported flight ${sol.time.toFixed(2)} vs flown ${f.t.toFixed(2)}`);
      assert.ok(Math.abs(f.apex - sol.apex) < 0.1, `${type} ${dist}: apex ${sol.apex.toFixed(2)} vs ${f.apex.toFixed(2)}`);
    }
  }
});

test('the solver stays accurate with heavier drag and other gravity (the Coaching-Lab sliders are live)', () => {
  for (const over of [{ airDrag: 0.01 }, { airDrag: 0 }, { gravity: 8 }, { gravity: 14, airDrag: 0.004 }]) {
    const params = resolveParams(over);
    const d = qb(99, params);
    for (const type of ['bullet', 'touch', 'lob']) {
      const sol = solveThrow(10, 20, 2.1, 10 + 22, 20 - 9, undefined, type, d, params, {});
      assert.equal(sol.inRange, true);
      const s = { ...sol, aimX: sol.aimX - 10, aimY: sol.aimY - 20 };
      assert.ok(flySolution(s, 2.1, params).miss < 0.3, `${type} ${JSON.stringify(over)}`);
    }
  }
  // more drag = slower arrival; more gravity = a steeper launch
  const d = qb(80);
  const a = solveThrow(0, 0, 2.1, 30, 0, 1.4, 'bullet', d, resolveParams({ airDrag: 0 }), {});
  const b = solveThrow(0, 0, 2.1, 30, 0, 1.4, 'bullet', d, resolveParams({ airDrag: 0.01 }), {});
  assert.ok(b.time > a.time + 0.05);
  const c = solveThrow(0, 0, 2.1, 30, 0, 1.4, 'bullet', d, resolveParams({ gravity: 14 }), {});
  assert.ok(c.angle > a.angle + 0.03);
});

test('range grows monotonically with throw power: about 60 yd at 99, about 45 yd at 50', () => {
  let prev = 0;
  const ranges = {};
  for (const thp of [0, 20, 40, 50, 60, 80, 99]) {
    const d = qb(thp);
    const r = maxRange(P, d.throwVelMax, 2.15, 0);
    ranges[thp] = r;
    assert.ok(r > prev + 0.5, `thp ${thp}: ${r.toFixed(1)} yd is farther than ${prev.toFixed(1)}`);
    prev = r;
  }
  assert.ok(ranges[99] >= 59 && ranges[99] <= 68, `99 power carries ${ranges[99].toFixed(1)} yd`);
  assert.ok(ranges[50] >= 41 && ranges[50] <= 48, `50 power carries ${ranges[50].toFixed(1)} yd`);
  assert.ok(ranges[0] >= 27 && ranges[0] <= 34, `0 power carries ${ranges[0].toFixed(1)} yd`);
});

test('inRange is honest: just inside the arm it arrives, beyond it the heave falls short', () => {
  for (const thp of [50, 99]) {
    const d = qb(thp);
    const reach = maxRange(P, d.throwVelMax, 2.15, 1.4);
    const inside = solveThrow(0, 0, 2.15, reach - 1.5, 0, 1.4, 'bullet', d, P, {});
    assert.equal(inside.inRange, true, `thp ${thp}: ${(reach - 1.5).toFixed(1)} yd is reachable`);
    assert.ok(flySolution(inside, 2.15, P).miss < 0.3);
    for (const type of TYPES) {
      const beyond = solveThrow(0, 0, 2.15, reach + 4, 0, 1.4, type, d, P, {});
      assert.equal(beyond.inRange, false, `thp ${thp} ${type}: ${(reach + 4).toFixed(1)} yd is out of range`);
      assert.ok(Number.isFinite(beyond.vx) && Number.isFinite(beyond.time) && beyond.angle > 0.4, 'a real heave, not NaN');
      const f = flySolution(beyond, 2.15, P);
      assert.ok(f.landX < reach + 4 - 1.5, `it lands short (${f.landX.toFixed(1)} of ${(reach + 4).toFixed(1)} yd)`);
      assert.ok(f.landX > reach - 6, 'but it is his best heave');
    }
  }
  // a weak arm cannot throw the 45-yarder a strong arm can
  assert.equal(solveThrow(0, 0, 2.15, 46, 0, 1.4, 'bullet', qb(30), P, {}).inRange, false);
  assert.equal(solveThrow(0, 0, 2.15, 46, 0, 1.4, 'bullet', qb(99), P, {}).inRange, true);
  // a slower type that cannot get there at its own pace is thrown with everything he has
  const d = qb(50);
  const far = maxRange(P, d.throwVelMax, 2.15, 1.5) - 2;
  const touch = solveThrow(0, 0, 2.15, far, 0, undefined, 'touch', d, P, {});
  assert.equal(touch.inRange, true);
  assert.ok(touch.speed > d.throwVelMax * 0.95);
});

test('trajectory shapes: bullet arrives before touch before lob, and each flies higher than the last', () => {
  for (const thp of [50, 99]) {
    const d = qb(thp);
    for (const dist of thp === 99 ? [8, 15, 25, 35] : [8, 15, 25]) {
      const bullet = solveThrow(0, 0, 2.15, dist, 0, undefined, 'bullet', d, P, {});
      const touch = solveThrow(0, 0, 2.15, dist, 0, undefined, 'touch', d, P, {});
      const lob = solveThrow(0, 0, 2.15, dist, 0, undefined, 'lob', d, P, {});
      assert.ok(bullet.time < touch.time - 0.02, `${dist} yd: bullet ${bullet.time.toFixed(2)} s < touch ${touch.time.toFixed(2)} s`);
      assert.ok(touch.time < lob.time - 0.05, `${dist} yd: touch ${touch.time.toFixed(2)} s < lob ${lob.time.toFixed(2)} s`);
      assert.ok(bullet.apex <= touch.apex + 1e-9 && touch.apex < lob.apex);
      assert.ok(bullet.angle < touch.angle && touch.angle < lob.angle);
      assert.ok(Math.abs(lob.angle - LOB_ANGLE) < 1e-9, 'a lob in range is launched at the lob angle');
      assert.ok(bullet.speed > touch.speed && touch.speed > lob.speed * 0.99);
    }
  }
  // a stronger arm gets the same bullet there sooner
  assert.ok(solveThrow(0, 0, 2.15, 20, 0, undefined, 'bullet', qb(99), P, {}).time
    < solveThrow(0, 0, 2.15, 20, 0, undefined, 'bullet', qb(50), P, {}).time - 0.05);
  // high and low arrive at their heights
  const d = qb(80);
  assert.ok(solveThrow(0, 0, 2.15, 18, 0, undefined, 'high', d, P, {}).aimZ >= 2.6);
  assert.ok(solveThrow(0, 0, 2.15, 18, 0, undefined, 'low', d, P, {}).aimZ <= 0.6);
  assert.ok(solveThrow(0, 0, 2.15, 18, 0, undefined, 'high', d, P, {}).angle > solveThrow(0, 0, 2.15, 18, 0, undefined, 'low', d, P, {}).angle);
  // an explicit arrival height wins over the type's default
  assert.equal(solveThrow(0, 0, 2.15, 18, 0, 2.0, 'bullet', d, P, {}).aimZ, 2.0);
  // unknown type -> bullet
  assert.equal(solveThrow(0, 0, 2.15, 18, 0, undefined, 'spiral', d, P, {}).type, 'bullet');
});

test('a touch pass clears the obstacle a bullet hits, and still lands on the aim point', () => {
  const d = qb(85);
  for (const [dist, obsDist, obsHeight] of [[20, 8, 3.4], [16, 10, 3.2], [28, 12, 5.4], [12, 5, 3.0]]) {
    const clearance = { dist: obsDist, height: obsHeight };
    const bullet = solveThrow(0, 0, 2.15, dist, 0, undefined, 'bullet', d, P, {}, clearance);
    const plain = solveThrow(0, 0, 2.15, dist, 0, undefined, 'touch', d, P, {});
    const touch = solveThrow(0, 0, 2.15, dist, 0, undefined, 'touch', d, P, {}, { clearance });
    assert.equal(bullet.clears, false, `bullet over ${dist} yd is ${bullet.clearZ.toFixed(2)} yd high at ${obsDist} yd: under ${obsHeight}`);
    assert.equal(touch.clears, true);
    assert.equal(touch.inRange, true);
    const fb = flySolution(bullet, 2.15, P, obsDist);
    const ft = flySolution(touch, 2.15, P, obsDist);
    assert.ok(fb.probeZ < obsHeight, 'the bullet really is below the top of the obstacle');
    assert.ok(ft.probeZ >= obsHeight + CLEARANCE_MARGIN - 0.03, `the touch pass really clears it (${ft.probeZ.toFixed(2)} yd over ${obsHeight})`);
    assert.ok(ft.probeZ < obsHeight + CLEARANCE_MARGIN + 0.25, 'and by no more than it needs: the flattest arc that clears');
    assert.ok(ft.miss < 0.3, `and still lands on the aim point (${ft.miss.toFixed(3)} yd)`);
    assert.ok(touch.angle >= plain.angle - 1e-9 && touch.angle <= MAX_LAUNCH_ANGLE + 1e-9);
    assert.ok(touch.time >= plain.time - 1e-9, 'clearing it costs hang time');
    assert.equal(plain.clears, null, 'no constraint, no verdict');
  }
  // an obstacle the plain touch pass already clears changes nothing
  const easy = { dist: 10, height: 1.0 };
  const a = solveThrow(0, 0, 2.15, 20, 0, undefined, 'touch', d, P, {});
  const b = solveThrow(0, 0, 2.15, 20, 0, undefined, 'touch', d, P, {}, easy);
  assert.equal(b.clears, true);
  assert.ok(Math.abs(a.angle - b.angle) < 1e-12 && Math.abs(a.speed - b.speed) < 1e-12);
});

test('lead and back-shoulder placement follow the receiver\'s path', () => {
  const d = qb(80);
  // receiver running straight downfield at 8 yd/s near the right sideline (small y)
  const o = { recvVx: 8, recvVy: 0 };
  const lead = solveThrow(0, 26, 2.15, 25, 8, undefined, 'lead', d, P, {}, o);
  const bs = solveThrow(0, 26, 2.15, 25, 8, undefined, 'back_shoulder', d, P, {}, o);
  const bullet = solveThrow(0, 26, 2.15, 25, 8, undefined, 'bullet', d, P, {}, o);
  assert.ok(lead.aimX > 25.5 && Math.abs(lead.aimY - 8) < 1e-9, 'lead: ahead on his path');
  assert.ok(bs.aimX < 24.5, 'back shoulder: short of his path');
  assert.ok(bs.aimY < 8 - 0.3, 'back shoulder: outside, toward the near sideline');
  assert.ok(bs.aimZ >= 1.5 && bs.aimZ <= 1.8, 'at shoulder height');
  assert.equal(bullet.aimX, 25);
  // and on the other side of the field "outside" is the other way
  assert.ok(solveThrow(0, 26, 2.15, 25, 46, undefined, 'back_shoulder', d, P, {}, o).aimY > 46.3);
  for (const s of [lead, bs]) assert.ok(flySolution({ ...s, aimY: s.aimY - 26 }, 2.15, P).miss < 0.3);
});

test('flightTime / estimateFlightTime agree with the solver; predictLanding agrees with the flight', () => {
  for (const thp of [40, 70, 99]) {
    const d = qb(thp);
    for (const type of TYPES) {
      for (const dist of [5, 12, 20, 30, 38]) {
        const sol = solveThrow(0, 0, 2.15, dist, 0, undefined, type, d, P, {});
        if (!sol.inRange) continue;
        const est = flightTime(dist, type, d, P);
        assert.ok(Math.abs(est - sol.time) / sol.time < 0.15, `${type} ${dist} yd thp ${thp}: estimate ${est.toFixed(2)} vs ${sol.time.toFixed(2)} s`);
      }
    }
    assert.ok(flightTime(20, 'bullet', d) < flightTime(20, 'touch', d));
    assert.ok(flightTime(20, 'touch', d) < flightTime(20, 'lob', d));
    assert.ok(flightTime(10, 'bullet', d) < flightTime(25, 'bullet', d));
    assert.equal(flightTime(0, 'bullet', d), 0);
  }
  assert.ok(flightTime(20, 'bullet', qb(99)) < flightTime(20, 'bullet', qb(40)));
  assert.ok(estimateFlightTime(P, 20, 25) < estimateFlightTime(P, 20, 18));
  assert.equal(throwSpeed(qb(99), 'bullet'), qb(99).throwVelMax);
  // predictLanding from the release state finds the aim point (no wind)
  const d = qb(90);
  for (const type of ['bullet', 'touch', 'lob']) {
    const sol = solveThrow(5, 10, 2.15, 30, 22, undefined, type, d, P, {});
    const land = predictLanding({ x: 5, y: 10, z: 2.15, vx: sol.vx, vy: sol.vy, vz: sol.vz }, P, sol.aimZ, {});
    assert.ok(Math.hypot(land.x - 30, land.y - 22) < 0.9, `${type}: predicted ${land.x.toFixed(1)}, ${land.y.toFixed(1)}`);
    assert.ok(Math.abs(land.t - sol.time) < 0.06);
  }
  // legacy helper: lowest arc, honest about range
  const s = solveLaunch(P, 25, 2.1, 1.4, 25, {});
  assert.ok(s.ok && s.angle > 0 && s.angle < 0.4 && s.time > 1);
  assert.equal(solveLaunch(P, 90, 2.1, 1.4, 20, {}).ok, false);
});

test('wind pushes the ball (scaled by windEffect); a tail wind carries it farther', () => {
  const d = qb(85);
  const sol = solveThrow(0, 0, 2.15, 35, 0, undefined, 'touch', d, P, {});
  const calm = flySolution(sol, 2.15, P, 0);
  const cross = flySolution(sol, 2.15, P, 0, 0, 8);
  const tail = flySolution(sol, 2.15, P, 0, 8, 0);
  const head = flySolution(sol, 2.15, P, 0, -8, 0);
  assert.ok(Math.abs(calm.landY) < 1e-9);
  assert.ok(cross.landY > 0.8 && cross.landY < 8, `8 yd/s cross wind drifts a 35 yd pass ${cross.landY.toFixed(2)} yd`);
  assert.ok(tail.landX > calm.landX + 0.5 && head.landX < calm.landX - 0.5);
  const stronger = flySolution(sol, 2.15, P, 0, 0, 16);
  assert.ok(stronger.landY > cross.landY * 1.7);
});
