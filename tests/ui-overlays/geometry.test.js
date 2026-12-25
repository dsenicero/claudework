// Film-study overlay geometry (src/ui/features/overlays/geometry.js): pure functions, no DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  angleDiff, pointSegment, leverage, leverageLabel, separationBand, nearestOpponent, laneObstruction, timeToReach,
  pocketCup, engagementState, intercept, pursuitQuality, findConflicts, conflictLabel,
  LANE_BLOCK_YD, LANE_TIGHT_YD, SEP_OPEN_YD, SEP_TIGHT_YD,
} from '../../src/ui/features/overlays/geometry.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ~ ${b}`);
const P = (team, x, y, extra) => ({ team, x, y, vx: 0, vy: 0, state: 'route', engagedWith: -1, ...(extra || {}) });

test('angleDiff wraps around +-PI', () => {
  near(angleDiff(3.1, -3.1), 2 * Math.PI - 6.2);
  near(angleDiff(0, Math.PI / 2), Math.PI / 2);
  near(angleDiff(-0.2, 0.2), 0.4);
});

test('pointSegment: projection, clamping and distance', () => {
  const o = pointSegment(5, 3, 0, 0, 10, 0, {});
  near(o.dist, 3); near(o.t, 0.5); near(o.x, 5); near(o.y, 0);
  const before = pointSegment(-4, 3, 0, 0, 10, 0, {});
  near(before.t, 0); near(before.dist, 5); assert.ok(before.raw < 0);
  const zero = pointSegment(1, 1, 2, 2, 2, 2, {});
  near(zero.dist, Math.SQRT2);
});

test('leverage: inside is the ball side, over is deeper; both sides of the field', () => {
  // Receiver on the offense's right (y below the ball at 26.67). A defender at larger y is inside.
  let l = leverage(50, 10, 56, 12, 26.67, {});
  assert.equal(l.lateral, 'inside'); assert.equal(l.vertical, 'over');
  l = leverage(50, 10, 48, 8, 26.67, {});
  assert.equal(l.lateral, 'outside'); assert.equal(l.vertical, 'under');
  // Mirror: receiver on the left (y above the ball). Larger y is now outside.
  l = leverage(50, 45, 50.2, 47, 26.67, {});
  assert.equal(l.lateral, 'outside'); assert.equal(l.vertical, 'even');
  l = leverage(50, 45, 55, 45.3, 26.67, {});
  assert.equal(l.lateral, 'head'); assert.equal(l.vertical, 'over');
  near(l.dDepth, 5); near(l.dist, Math.hypot(5, 0.3));
  assert.equal(leverageLabel(l), 'head-up / over');
});

test('separationBand uses the documented thresholds', () => {
  assert.equal(separationBand(SEP_OPEN_YD), 'open');
  assert.equal(separationBand(SEP_OPEN_YD - 0.01), 'contested');
  assert.equal(separationBand(SEP_TIGHT_YD), 'contested');
  assert.equal(separationBand(SEP_TIGHT_YD - 0.01), 'covered');
});

test('nearestOpponent ignores team-mates and players who are down', () => {
  const players = [P('O', 50, 20), P('O', 50.5, 20), P('D', 51, 20, { state: 'down' }), P('D', 54, 20), P('D', 50, 27)];
  const o = nearestOpponent(players, 0, {});
  assert.equal(o.idx, 3); near(o.dist, 4);
  assert.equal(nearestOpponent([P('O', 1, 1)], 0, {}).idx, -1);
});

test('laneObstruction: a defender on the lane blocks it, one beside it squeezes it, one far away does not', () => {
  const qb = [38, 26];
  const rec = [58, 26];
  const mk = (d) => [P('O', qb[0], qb[1]), P('O', rec[0], rec[1]), d];
  let o = laneObstruction(mk(P('D', 48, 26.5)), qb[0], qb[1], rec[0], rec[1], {});
  assert.equal(o.idx, 2); assert.equal(o.level, 2); near(o.dist, 0.5); near(o.t, 0.5); near(o.x, 48); near(o.y, 26);
  o = laneObstruction(mk(P('D', 48, 26 + (LANE_BLOCK_YD + LANE_TIGHT_YD) / 2)), qb[0], qb[1], rec[0], rec[1], {});
  assert.equal(o.level, 1);
  o = laneObstruction(mk(P('D', 48, 26 + LANE_TIGHT_YD + 0.5)), qb[0], qb[1], rec[0], rec[1], {});
  assert.equal(o.level, 0); assert.equal(o.idx, -1);
});

test('laneObstruction: the cover man on the receiver, a defender behind the QB and an engaged rusher do not block', () => {
  const players = [P('D', 57.5, 26.2), P('D', 30, 26), P('D', 44, 26.9, { engagedWith: 3 })];
  let o = laneObstruction(players, 38, 26, 58, 26, {});
  assert.equal(o.level, 0, 'defender at the catch point is coverage, not a lane defender');
  // The same rusher, no longer engaged, is in the lane.
  players[2].engagedWith = -1;
  o = laneObstruction(players, 38, 26, 58, 26, {});
  assert.equal(o.level, 2); assert.equal(o.idx, 2);
  // An engaged rusher standing right on the line still counts.
  players[2] = P('D', 44, 26.2, { engagedWith: 3 });
  assert.equal(laneObstruction(players, 38, 26, 58, 26, {}).level, 2);
});

test('timeToReach: closing speed along the line and time at that rate', () => {
  let o = timeToReach(0, 0, 5, 0, 10, 0, 0, 0, {});
  near(o.dist, 10); near(o.closing, 5); near(o.time, 2);
  o = timeToReach(0, 0, 5, 0, 10, 0, 5, 0, {});
  near(o.closing, 0); assert.equal(o.time, Infinity);
  o = timeToReach(0, 0, 0, 4, 10, 0, 0, 0, {});
  assert.equal(o.time, Infinity, 'running sideways is not closing');
});

test('pocketCup: orders blockers across the field and closes the shape with the quarterback', () => {
  const xs = new Float64Array([34.5, 34, 34.2, 34, 34.5, 0]);
  const ys = new Float64Array([30, 24, 26, 28, 22, 0]);
  const out = { px: new Float64Array(8), py: new Float64Array(8) };
  pocketCup(xs, ys, 5, 29, 26, out);
  assert.equal(out.n, 6);
  assert.deepEqual(Array.from(out.py.slice(0, 6)), [22, 24, 26, 28, 30, 26]);
  near(out.width, 8);
  near(out.depth, (34.5 + 34 + 34.2 + 34 + 34.5) / 5 - 29);
  assert.ok(out.area > 15 && out.area < 30, `area ${out.area}`);
  // A collapsed pocket is smaller.
  const xs2 = new Float64Array([31, 30.5, 30.6, 30.5, 31]);
  const ys2 = new Float64Array([28, 25, 26, 27, 24]);
  const small = { px: new Float64Array(8), py: new Float64Array(8) };
  pocketCup(xs2, ys2, 5, 29, 26, small);
  assert.ok(small.area < out.area / 3);
  assert.equal(pocketCup(xs2, ys2, 1, 29, 26, small).n, 0, 'one blocker is not a pocket');
});

test('engagementState reads who is winning from the rusher\'s movement toward the quarterback', () => {
  assert.equal(engagementState(35, 26, -2.5, 0, 29, 26, {}).state, 'rusher');
  assert.equal(engagementState(35, 26, -0.8, 0, 29, 26, {}).state, 'even');
  assert.equal(engagementState(35, 26, 0.3, 0, 29, 26, {}).state, 'blocker');
  assert.equal(engagementState(35, 26, 0, 3, 29, 26, {}).state, 'blocker', 'sliding sideways gains nothing');
  near(engagementState(35, 26, -2.5, 0, 29, 26, {}).toward, 2.5);
});

test('intercept: meets a constant-velocity carrier; reports when the angle is impossible', () => {
  // Carrier runs +x at 8 from (50, 20); pursuer 10 yd to the side at 10 yd/s.
  const o = intercept(50, 30, 10, 50, 20, 8, 0, {});
  assert.ok(o.ok);
  near(Math.hypot(o.x - 50, o.y - 30), 10 * o.t, 1e-6);
  near(o.x, 50 + 8 * o.t, 1e-9); near(o.y, 20);
  near(o.t, 10 / 6, 1e-9);
  // Slower pursuer directly behind a faster carrier never gets there.
  const no = intercept(40, 20, 7, 50, 20, 9, 0, {});
  assert.equal(no.ok, false); near(no.x, 50); near(no.y, 20);
  // Same speed, carrier running at him: meets half way.
  const eq = intercept(60, 20, 8, 50, 20, 8, 0, {});
  assert.ok(eq.ok); near(eq.t, 10 / 16, 1e-9);
  // Standing target.
  const st = intercept(0, 0, 5, 3, 4, 0, 0, {});
  assert.ok(st.ok); near(st.t, 1);
});

test('pursuitQuality grades the actual direction against the intercept line', () => {
  assert.equal(pursuitQuality(0, 0, 8, 0, 10, 0, {}).grade, 'good');
  assert.equal(pursuitQuality(0, 0, 8, 4.5, 10, 0, {}).grade, 'flat');
  assert.equal(pursuitQuality(0, 0, 0, 8, 10, 0, {}).grade, 'poor');
  assert.equal(pursuitQuality(0, 0, 0.1, 0, 10, 0, {}).grade, 'poor', 'standing still far from the spot');
  assert.equal(pursuitQuality(0, 0, 0, 0, 0.3, 0, {}).grade, 'good', 'already there');
});

function conflictSetup(def, recs) {
  const players = [def, ...recs];
  const out = [];
  for (let i = 0; i < 4; i++) out.push({ def: -1, a: -1, b: -1, kind: '', score: 0 });
  const recIdx = new Int16Array(recs.map((_, i) => i + 1));
  const n = findConflicts(players, new Int16Array([0]), 1, recIdx, recs.length, 45, out);
  return { n, out };
}

test('findConflicts: high-low bind on an underneath defender', () => {
  const { n, out } = conflictSetup(P('D', 52, 14), [P('O', 57, 12), P('O', 48, 15)]);
  assert.equal(n, 1);
  assert.equal(out[0].kind, 'high_low'); assert.equal(out[0].a, 1); assert.equal(out[0].b, 2);
  assert.ok(out[0].score > 0 && out[0].score < 1);
  assert.equal(conflictLabel(out[0].kind), 'High-low bind');
});

test('findConflicts: horizontal stretch on a deep defender between two verticals', () => {
  const { n, out } = conflictSetup(P('D', 62, 26), [P('O', 60, 32), P('O', 61, 20)]);
  assert.equal(n, 1);
  assert.equal(out[0].kind, 'horizontal'); assert.equal(out[0].a, 1); assert.equal(out[0].b, 2);
});

test('findConflicts: no bind from one receiver, far receivers, or the pre-snap line-up', () => {
  assert.equal(conflictSetup(P('D', 52, 14), [P('O', 57, 12)]).n, 0);
  assert.equal(conflictSetup(P('D', 52, 14), [P('O', 57, 12), P('O', 48, 30)]).n, 0, 'low receiver too far away');
  // Pre-snap: two receivers on the line either side of a linebacker 4.5 yd deep.
  assert.equal(conflictSetup(P('D', 49.5, 26), [P('O', 45, 31), P('O', 45, 21)]).n, 0);
  // Two receivers at the same depth on the same side.
  assert.equal(conflictSetup(P('D', 52, 14), [P('O', 53, 18), P('O', 53, 20)]).n, 0);
});

test('findConflicts: picks the tightest bind and respects the output capacity', () => {
  const players = [P('D', 52, 14), P('D', 52, 40), P('O', 57, 12), P('O', 48, 15), P('O', 59, 9), P('O', 57, 41), P('O', 49, 39)];
  const out = [{}, {}];
  const n = findConflicts(players, new Int16Array([0, 1]), 2, new Int16Array([2, 3, 4, 5, 6]), 5, 45, out);
  assert.equal(n, 2);
  assert.equal(out[0].def, 0); assert.equal(out[0].a, 2, 'nearer deep receiver wins over the farther one');
  assert.equal(out[1].def, 1); assert.equal(out[1].kind, 'high_low');
  const one = [{}];
  assert.equal(findConflicts(players, new Int16Array([0, 1]), 2, new Int16Array([2, 3, 4, 5, 6]), 5, 45, one), 1);
});
