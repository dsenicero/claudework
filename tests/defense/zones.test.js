import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZONE_IDS, ZONE_PARAM_DEFS, defaultZoneParams, resolveZoneParams, zoneFamily, zoneSide, isDeepZone, zoneLabel, zoneGeometry,
  makeZone, customRectZone, customPolyZone, zoneBounds, zoneContains, zoneOutline, refreshZone,
} from '../../src/defense/zones.js';
import { analyseOffense } from '../../src/defense/numbering.js';
import { FIELD } from '../../src/core/constants.js';
import { FIXTURES } from './fixtures.js';

const STD = ZONE_IDS.filter((z) => z !== 'custom');
const BALLS = [FIELD.CENTER_Y, FIELD.HASH_L, FIELD.HASH_R];
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

test('the zone id list is the contract list', () => {
  const expected = ['deep_third_L', 'deep_third_M', 'deep_third_R', 'deep_half_L', 'deep_half_R', 'deep_quarter_1', 'deep_quarter_2',
    'deep_quarter_3', 'deep_quarter_4', 'flat_L', 'flat_R', 'hard_flat_L', 'hard_flat_R', 'soft_flat_L', 'soft_flat_R', 'curl_flat_L',
    'curl_flat_R', 'hook_L', 'hook_R', 'hook_curl_L', 'hook_curl_R', 'middle_hook', 'tampa_middle', 'robber', 'custom'];
  assert.deepEqual(ZONE_IDS.slice().sort(), expected.slice().sort());
});

test('every standard zone has sane geometry at every ball spot, inside the field', () => {
  for (const ballY of BALLS) {
    for (const z of STD) {
      const g = zoneGeometry(z, { ballY, losX: 35 });
      const tag = `${z} @ ${ballY.toFixed(1)}`;
      assert.ok(g, tag);
      assert.equal(g.zone, z);
      const b = g.bounds;
      assert.ok(b.dx1 > b.dx0 && b.dy1 > b.dy0, tag + ' bounds ordered');
      assert.ok(near(g.width, b.dy1 - b.dy0) && near(g.depth, b.dx1 - b.dx0), tag + ' width/depth match bounds');
      assert.ok(g.landmark.dx >= b.dx0 && g.landmark.dx <= b.dx1 && g.landmark.dy >= b.dy0 && g.landmark.dy <= b.dy1, tag + ' landmark inside');
      assert.ok(ballY + b.dy0 >= -0.01 && ballY + b.dy1 <= FIELD.WIDTH + 0.01, tag + ' inside the sidelines');
      assert.ok(b.dx0 >= 0 && 35 + b.dx1 <= FIELD.LENGTH + 0.01, tag + ' in front of the end line');
      assert.ok(zoneContains(makeZone(z, { ballY, losX: 35 }), g.landmark.dx, g.landmark.dy), tag + ' contains its landmark');
      const side = zoneSide(z);
      if (side === 'L') assert.ok(g.landmark.dy > 0, tag + ' left of the ball');
      if (side === 'R') assert.ok(g.landmark.dy < 0, tag + ' right of the ball');
    }
  }
  assert.equal(zoneGeometry('custom', {}), null);
  assert.equal(zoneGeometry('nope', {}), null);
  assert.throws(() => makeZone('nope', {}));
});

test('deep thirds, halves and quarters partition the FIELD width (and therefore shift with the hash)', () => {
  for (const ballY of BALLS) {
    const span = (ids) => ids.map((z) => zoneGeometry(z, { ballY }).bounds);
    for (const ids of [['deep_third_R', 'deep_third_M', 'deep_third_L'], ['deep_half_R', 'deep_half_L'],
      ['deep_quarter_4', 'deep_quarter_3', 'deep_quarter_2', 'deep_quarter_1']]) {
      const bs = span(ids);
      assert.ok(near(ballY + bs[0].dy0, 0), ids[0] + ' starts at the right sideline');
      assert.ok(near(ballY + bs[bs.length - 1].dy1, FIELD.WIDTH), 'ends at the left sideline');
      for (let i = 1; i < bs.length; i++) assert.ok(near(bs[i].dy0, bs[i - 1].dy1), ids[i] + ' abuts its neighbour');
      for (const b of bs) assert.ok(near(b.dy1 - b.dy0, FIELD.WIDTH / ids.length), 'equal shares');
    }
  }
  // ball on the left hash: the left deep half has less width left of the ball than right of... the zone itself is fixed in the field
  const l = zoneGeometry('deep_half_L', { ballY: FIELD.HASH_L });
  const m = zoneGeometry('deep_half_L', { ballY: FIELD.CENTER_Y });
  assert.ok(near(l.landmark.dy + FIELD.HASH_L, m.landmark.dy + FIELD.CENTER_Y));
});

test('families, sides, labels and deep flags', () => {
  assert.equal(zoneFamily('hard_flat_L'), 'hardFlat');
  assert.equal(zoneFamily('soft_flat_R'), 'softFlat');
  assert.equal(zoneFamily('flat_R'), 'flat');
  assert.equal(zoneFamily('hook_curl_L'), 'hookCurl');
  assert.equal(zoneFamily('hook_L'), 'hook');
  assert.equal(zoneFamily('curl_flat_R'), 'curlFlat');
  assert.equal(zoneFamily('middle_hook'), 'middleRead');
  assert.equal(zoneFamily('tampa_middle'), 'tampaMiddle');
  assert.equal(zoneFamily('deep_quarter_3'), 'deepQuarter');
  assert.equal(zoneFamily('custom'), 'custom');
  assert.equal(zoneSide('deep_quarter_1'), 'L');
  assert.equal(zoneSide('deep_quarter_4'), 'R');
  assert.equal(zoneSide('deep_third_M'), 'M');
  assert.equal(zoneSide('robber'), 'M');
  for (const z of STD) {
    assert.equal(isDeepZone(z), /^deep_/.test(z), z);
    assert.ok(zoneLabel(z).length > 3);
  }
  assert.equal(zoneLabel('deep_quarter_2'), 'Deep quarter 2');
  assert.equal(zoneLabel('hook_L'), 'Hook (L)');
});

test('Tampa middle landmark is at least 6 yd deeper than the middle hook; relative depths are football-sane', () => {
  for (const ballY of BALLS) {
    const d = (z) => zoneGeometry(z, { ballY }).landmark.dx;
    assert.ok(d('tampa_middle') - d('middle_hook') >= 6);
    assert.ok(d('tampa_middle') >= 18 && d('tampa_middle') <= 22);
    assert.ok(d('middle_hook') >= 10 && d('middle_hook') <= 12);
    assert.ok(d('hard_flat_L') < d('soft_flat_L'));
    assert.ok(d('hard_flat_L') < d('curl_flat_L'));
    assert.ok(d('deep_half_L') > d('hook_curl_L'));
    assert.ok(d('deep_third_M') > d('robber'));
  }
});

test('all nine editable families respond to depth and width edits', () => {
  const fams = { hardFlat: 'hard_flat_L', softFlat: 'soft_flat_L', curlFlat: 'curl_flat_L', hook: 'hook_L', hookCurl: 'hook_curl_L',
    middleRead: 'middle_hook', deepHalf: 'deep_half_L', deepThird: 'deep_third_L', deepQuarter: 'deep_quarter_1' };
  for (const fam of Object.keys(fams)) {
    assert.ok(ZONE_PARAM_DEFS[fam], fam + ' is documented');
    const base = zoneGeometry(fams[fam], {});
    const def = defaultZoneParams()[fam];
    const deeper = zoneGeometry(fams[fam], { zoneParams: { [fam]: { depth: def.depth + 3 } } });
    assert.ok(near(deeper.landmark.dx, base.landmark.dx + 3), fam + ' depth edit moves the landmark');
    const w = (def.width || base.width) - 3;
    const narrower = zoneGeometry(fams[fam], { zoneParams: { [fam]: { width: w } } });
    assert.ok(near(narrower.width, w), fam + ' width edit: ' + narrower.width + ' vs ' + w);
  }
  const tall = zoneGeometry('hook_L', { zoneParams: { hook: { span: 14 } } });
  assert.ok(near(tall.depth, 14));
  const floor = zoneGeometry('deep_third_M', { zoneParams: { deepThird: { floor: 16, depth: 20 } } });
  assert.equal(floor.bounds.dx0, 16);
});

test('resolveZoneParams clamps and ignores junk', () => {
  const p = resolveZoneParams({ hook: { depth: 999, width: -4, bogus: 1 }, nope: { depth: 3 }, flat: 'x', curlFlat: { depth: NaN } });
  assert.equal(p.hook.depth, 30);
  assert.equal(p.hook.width, 3);
  assert.equal(p.hook.bogus, undefined);
  assert.equal(p.nope, undefined);
  assert.deepEqual(p.flat, defaultZoneParams().flat);
  assert.equal(p.curlFlat.depth, ZONE_PARAM_DEFS.curlFlat.depth);
  assert.deepEqual(resolveZoneParams(null), defaultZoneParams());
  const a = defaultZoneParams();
  a.hook.depth = 1;
  assert.notEqual(defaultZoneParams().hook.depth, 1);
});

test('formation width moves the curl and flat landmarks', () => {
  const wide = analyseOffense(FIXTURES.gunTripsRight());
  const bunch = analyseOffense(FIXTURES.bunchRight());
  const cw = zoneGeometry('curl_flat_R', { analysis: wide });
  const cb = zoneGeometry('curl_flat_R', { analysis: bunch });
  assert.ok(cb.landmark.dy > cw.landmark.dy + 2, 'curl window follows the bunch inside');
  const fw = zoneGeometry('hard_flat_R', { analysis: wide });
  const fb = zoneGeometry('hard_flat_R', { analysis: bunch });
  assert.ok(fb.landmark.dy > fw.landmark.dy + 1, 'flat landmark squeezes toward a compressed formation');
  assert.ok(near(fb.bounds.dy0, -FIELD.CENTER_Y), 'but the flat still reaches the sideline');
  assert.ok(fb.width > fw.width);
  // the curl landmark sits between #1 and #2
  const z = wide.receivers.R[0].dy;
  const h = wide.receivers.R[1].dy;
  assert.ok(cw.landmark.dy > z && cw.landmark.dy < h);
});

test('hooks stay outside the ball and inside the numbers on a short boundary side', () => {
  for (const ballY of BALLS) {
    for (const z of ['hook_L', 'hook_R', 'hook_curl_L', 'hook_curl_R']) {
      const g = zoneGeometry(z, { ballY });
      const y = ballY + g.landmark.dy;
      assert.ok(y > 12.5 && y < FIELD.WIDTH - 12.5, z + ' inside the numbers at ' + ballY);
      assert.ok(Math.abs(g.landmark.dy) >= 2, z);
    }
  }
});

test('deep zones are clipped at the end line near the goal', () => {
  const g = zoneGeometry('deep_third_M', { losX: 104 });
  assert.equal(g.bounds.dx1, 16);
  assert.ok(g.landmark.dx <= 16 && g.landmark.dx >= g.bounds.dx0);
  const t = zoneGeometry('tampa_middle', { losX: 106 });
  assert.ok(106 + t.bounds.dx1 <= 120);
  assert.ok(t.landmark.dx <= t.bounds.dx1);
  const tight = zoneGeometry('deep_half_L', { losX: 109.5 });
  assert.ok(tight.bounds.dx1 > tight.bounds.dx0);
  assert.ok(109.5 + tight.bounds.dx1 <= 120.01);
});

test('custom rectangular zones', () => {
  const z = customRectZone({ dx: 12, dy: -6, width: 10, depth: 6 });
  assert.equal(z.type, 'zone');
  assert.equal(z.zone, 'custom');
  assert.deepEqual(z.landmark, { dx: 12, dy: -6 });
  assert.deepEqual(z.bounds, { dx0: 9, dx1: 15, dy0: -11, dy1: -1 });
  assert.ok(zoneContains(z, 10, -10));
  assert.ok(!zoneContains(z, 8.9, -10));
  assert.ok(!zoneContains(z, 10, 0));
  const b = customRectZone({ dx0: 20, dx1: 10, dy0: 5, dy1: -5, landmark: { dx: 99, dy: 0 } });
  assert.deepEqual(b.bounds, { dx0: 10, dx1: 20, dy0: -5, dy1: 5 });
  assert.equal(b.landmark.dx, 20);
  assert.equal(b.width, 10);
  assert.throws(() => customRectZone({ dx0: NaN, dx1: 1, dy0: 0, dy1: 1 }));
});

test('custom polygonal zones', () => {
  const tri = customPolyZone([{ dx: 5, dy: 0 }, { dx: 15, dy: 0 }, { dx: 10, dy: 9 }]);
  assert.equal(tri.zone, 'custom');
  assert.equal(tri.poly.length, 3);
  assert.ok(near(tri.landmark.dx, 10) && near(tri.landmark.dy, 3));
  assert.ok(zoneContains(tri, 10, 2));
  assert.ok(!zoneContains(tri, 6, 8)); // inside the bounding box but outside the triangle
  assert.ok(!zoneContains(tri, 20, 2));
  assert.equal(tri.width, 9);
  assert.equal(tri.depth, 10);
  // concave L-shape
  const L = customPolyZone([{ dx: 0, dy: 0 }, { dx: 10, dy: 0 }, { dx: 10, dy: 4 }, { dx: 4, dy: 4 }, { dx: 4, dy: 10 }, { dx: 0, dy: 10 }]);
  assert.ok(zoneContains(L, 2, 8));
  assert.ok(zoneContains(L, 8, 2));
  assert.ok(!zoneContains(L, 8, 8));
  const withLm = customPolyZone([{ dx: 0, dy: 0 }, { dx: 4, dy: 0 }, { dx: 4, dy: 4 }], { dx: 3, dy: 1 });
  assert.deepEqual(withLm.landmark, { dx: 3, dy: 1 });
  assert.throws(() => customPolyZone([{ dx: 0, dy: 0 }, { dx: 1, dy: 1 }]));
  assert.throws(() => customPolyZone([{ dx: 0, dy: 0 }, { dx: 1, dy: 'a' }, { dx: 2, dy: 2 }]));
});

test('zoneBounds / zoneContains fall back to a landmark-centred rectangle for bare contract zones', () => {
  const bare = { type: 'zone', zone: 'hook_L', landmark: { dx: 10, dy: 5 }, width: 8, depth: 6 };
  assert.deepEqual(zoneBounds(bare), { dx0: 7, dx1: 13, dy0: 1, dy1: 9 });
  assert.ok(zoneContains(bare, 12, 2));
  assert.ok(!zoneContains(bare, 14, 2));
  assert.equal(zoneContains(null, 0, 0), false);
  assert.equal(zoneBounds(null), null);
});

test('outline and refresh', () => {
  const z = makeZone('hook_R', { ballY: 26 });
  const o = zoneOutline(z, 35, 26);
  assert.equal(o.length, 4);
  assert.ok(o.every((p) => p.x >= 35 && p.y >= 0 && p.y <= FIELD.WIDTH));
  const poly = customPolyZone([{ dx: 5, dy: 0 }, { dx: 15, dy: 0 }, { dx: 10, dy: 9 }]);
  assert.deepEqual(zoneOutline(poly, 30, 20)[2], { x: 40, y: 29 });
  const moved = refreshZone(z, { ballY: FIELD.HASH_L });
  assert.equal(moved.zone, 'hook_R');
  assert.equal(refreshZone(poly, { ballY: 20 }), poly);
  const man = { type: 'man', targetId: 'X' };
  assert.equal(refreshZone(man, {}), man);
  assert.deepEqual(zoneOutline(null, 0, 0), []);
});
