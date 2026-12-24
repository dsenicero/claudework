import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clamp, clamp01, lerp, invLerp, remapClamped, smoothstep, approach, len, len2, dist, dist2, dot, cross,
  wrapAngle, angleDiff, angleBetween, angleOf, angleBetweenVec, turnToward, rotate, normalize,
  segmentParam, pointSegDist, closestApproach, intercept, polyContains, signedLineDist,
} from '../../src/core/vec.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

test('scalar helpers', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.equal(clamp(2, 0, 3), 2);
  assert.equal(clamp01(1.4), 1);
  assert.equal(clamp01(-0.1), 0);
  assert.equal(lerp(2, 6, 0.25), 3);
  assert.equal(invLerp(2, 6, 3), 0.25);
  assert.equal(invLerp(2, 2, 3), 0);
  assert.equal(remapClamped(15, 10, 20, 0, 100), 50);
  assert.equal(remapClamped(99, 10, 20, 0, 100), 100);
  assert.equal(remapClamped(5, 10, 20, 1, 0), 1);
  assert.equal(smoothstep(0, 1, 0.5), 0.5);
  assert.equal(smoothstep(0, 1, -2), 0);
  assert.equal(smoothstep(0, 1, 2), 1);
  assert.equal(approach(0, 10, 3), 3);
  assert.equal(approach(0, -10, 3), -3);
  assert.equal(approach(9, 10, 3), 10);
});

test('length / distance / products', () => {
  assert.equal(len(3, 4), 5);
  assert.equal(len2(3, 4), 25);
  assert.equal(dist(1, 1, 4, 5), 5);
  assert.equal(dist2(1, 1, 4, 5), 25);
  assert.equal(dot(1, 2, 3, 4), 11);
  assert.equal(cross(1, 0, 0, 1), 1);
  assert.equal(cross(0, 1, 1, 0), -1);
});

test('angle wrap and difference', () => {
  near(wrapAngle(0), 0);
  near(wrapAngle(Math.PI), Math.PI);
  near(wrapAngle(-Math.PI), Math.PI);
  near(wrapAngle(3 * Math.PI), Math.PI);
  near(wrapAngle(2 * Math.PI + 0.25), 0.25);
  near(wrapAngle(-2 * Math.PI - 0.25), -0.25);
  near(wrapAngle(100 * Math.PI + 1), 1, 1e-9);
  for (let a = -30; a <= 30; a += 0.37) {
    const w = wrapAngle(a);
    assert.ok(w > -Math.PI - 1e-12 && w <= Math.PI + 1e-12);
    near(Math.sin(w), Math.sin(a), 1e-9);
    near(Math.cos(w), Math.cos(a), 1e-9);
  }
  near(angleDiff(0.1, 0.4), 0.3);
  near(angleDiff(3.0, -3.0), 2 * Math.PI - 6, 1e-12); // short way across the +-PI seam
  near(angleDiff(-3.0, 3.0), -(2 * Math.PI - 6), 1e-12);
  near(angleBetween(-3.0, 3.0), 2 * Math.PI - 6, 1e-12);
  near(angleOf(0, 2), Math.PI / 2);
  assert.equal(angleOf(0, 0), 0);
  near(angleBetweenVec(1, 0, 0, 5), Math.PI / 2);
  near(angleBetweenVec(1, 0, -3, 0), Math.PI);
  assert.equal(angleBetweenVec(0, 0, 1, 1), 0);
});

test('turnToward takes the shortest arc and never overshoots', () => {
  near(turnToward(0, 1, 0.25), 0.25);
  near(turnToward(0, -1, 0.25), -0.25);
  near(turnToward(0, 0.1, 0.25), 0.1);
  near(turnToward(3.0, -3.0, 0.1), 3.1);
  near(turnToward(3.1, -3.1, 0.1), -3.1); // target is within one step across the seam
  near(turnToward(3.1, -3.0, 0.05), 3.15 - 2 * Math.PI, 1e-12); // crosses the seam, result stays wrapped
  near(turnToward(3.0, -3.0, 0.05), 3.05);
});

test('rotate and normalize write into out', () => {
  const o = { x: 0, y: 0 };
  assert.equal(rotate(1, 0, Math.PI / 2, o), o);
  near(o.x, 0);
  near(o.y, 1);
  rotate(1, 2, Math.PI, o);
  near(o.x, -1);
  near(o.y, -2);
  assert.equal(normalize(3, 4, o), 5);
  near(o.x, 0.6);
  near(o.y, 0.8);
  assert.equal(normalize(0, 0, o), 0);
  assert.equal(o.x, 0);
  assert.equal(o.y, 0);
});

test('point-to-segment distance and projection parameter', () => {
  const o = {};
  near(pointSegDist(5, 3, 0, 0, 10, 0, o), 3);
  near(o.t, 0.5);
  near(o.x, 5);
  near(o.y, 0);
  near(o.d, 3);
  // beyond the ends -> clamped
  near(pointSegDist(-3, 4, 0, 0, 10, 0, o), 5);
  assert.equal(o.t, 0);
  near(pointSegDist(13, 4, 0, 0, 10, 0, o), 5);
  assert.equal(o.t, 1);
  near(o.x, 10);
  // degenerate segment
  near(pointSegDist(3, 4, 0, 0, 0, 0, o), 5);
  assert.equal(o.t, 0);
  // works without out
  near(pointSegDist(0, 1, -1, 0, 1, 0), 1);
  near(segmentParam(2.5, 9, 0, 0, 10, 0), 0.25);
  // diagonal
  near(pointSegDist(0, 2, 0, 0, 2, 2), Math.SQRT2);
  near(signedLineDist(0, 2, 0, 0, 5, 0), 2);
  near(signedLineDist(0, -2, 0, 0, 5, 0), -2);
});

test('closest approach of two constant-velocity points', () => {
  const o = {};
  // head-on along x, offset 1 yd in y: meet in the middle at t = 1
  near(closestApproach(0, 0, 5, 0, 10, 1, -5, 0, undefined, o), 1);
  near(o.t, 1);
  near(o.d, 1);
  // diverging -> closest is now
  near(closestApproach(0, 0, -1, 0, 10, 0, 1, 0, undefined, o), 10);
  assert.equal(o.t, 0);
  // same velocity -> constant separation, t = 0
  near(closestApproach(0, 0, 2, 3, 3, 4, 2, 3, undefined, o), 5);
  assert.equal(o.t, 0);
  // maxT clamps
  near(closestApproach(0, 0, 5, 0, 10, 1, -5, 0, 0.5, o), Math.hypot(5, 1));
  near(o.t, 0.5);
  // perpendicular crossing: A (0,0)->+x at 4, B (4,-4)->+y at 4: both reach (4,0) at t=1
  near(closestApproach(0, 0, 4, 0, 4, -4, 0, 4, 10, o), 0);
  near(o.t, 1);
  // brute-force agreement
  let best = Infinity;
  for (let t = 0; t <= 5; t += 0.001) {
    best = Math.min(best, Math.hypot(1 + 3 * t - (9 - 2 * t), 2 + 1 * t - (-3 + 2.5 * t)));
  }
  near(closestApproach(1, 2, 3, 1, 9, -3, -2, 2.5, 5), best, 1e-4);
});

test('intercept solver', () => {
  const o = {};
  // stationary target
  near(intercept(0, 0, 5, 3, 4, 0, 0, o), 1);
  assert.equal(o.ok, true);
  near(o.x, 3);
  near(o.y, 4);
  // crossing target: verify the pursuer distance equals speed * t and the point is on the target's path
  const t = intercept(0, 0, 9, 10, 5, 0, -6, o);
  assert.ok(o.ok && t > 0);
  near(Math.hypot(o.x, o.y), 9 * t, 1e-9);
  near(o.x, 10);
  near(o.y, 5 - 6 * t, 1e-9);
  // earliest root is chosen: no smaller positive t satisfies reachability
  for (let s = 0; s < t - 1e-3; s += 0.01) {
    assert.ok(Math.hypot(10, 5 - 6 * s) > 9 * s);
  }
  // faster target running directly away cannot be caught
  assert.equal(intercept(0, 0, 8, 5, 0, 10, 0, o), Infinity);
  assert.equal(o.ok, false);
  assert.equal(o.t, Infinity);
  assert.equal(o.x, 5);
  // faster target running toward the pursuer can
  const t2 = intercept(0, 0, 8, 18, 0, -10, 0, o);
  near(t2, 1);
  near(o.x, 8);
  // equal speeds, target crossing in front
  const t3 = intercept(0, 0, 5, 10, 0, -5, 0, o);
  near(t3, 1);
  // equal speeds, running away
  assert.equal(intercept(0, 0, 5, 10, 0, 5, 0, o), Infinity);
  // already there
  assert.equal(intercept(2, 2, 5, 2, 2, 3, 3, o), 0);
  assert.equal(o.ok, true);
  // zero-speed pursuer on the target's path
  near(intercept(5, 0, 0, 0, 0, 5, 0, o), 1);
  // works without out
  near(intercept(0, 0, 5, 3, 4, 0, 0), 1);
});

test('polygon containment', () => {
  const sq = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
  assert.equal(polyContains(sq, 2, 2), true);
  assert.equal(polyContains(sq, 5, 2), false);
  assert.equal(polyContains(sq, -0.1, 2), false);
  assert.equal(polyContains(sq, 2, 4.1), false);
  // winding order does not matter
  assert.equal(polyContains(sq.slice().reverse(), 2, 2), true);
  // concave (L-shape)
  const L = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 4 }, { x: 0, y: 4 }];
  assert.equal(polyContains(L, 0.5, 3), true);
  assert.equal(polyContains(L, 3, 0.5), true);
  assert.equal(polyContains(L, 3, 3), false);
  // custom keys (ball-frame zone polygons)
  const z = [{ dx: 5, dy: -5 }, { dx: 15, dy: -5 }, { dx: 15, dy: 5 }, { dx: 5, dy: 5 }];
  assert.equal(polyContains(z, 10, 0, 'dx', 'dy'), true);
  assert.equal(polyContains(z, 2, 0, 'dx', 'dy'), false);
  assert.equal(polyContains([], 0, 0), false);
});
