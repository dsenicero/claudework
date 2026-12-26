import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import {
  ROUTE_TEMPLATES, ROUTE_IDS, ROUTE_CATEGORIES, getRouteTemplate, routeCategory, listRoutes, resolveRoute, routeLength, routeMaxDepth,
  mirrorRoute, describeRoute, isBackfieldAlign,
} from '../../src/offense/routes.js';

const SPEC = {
  vertical: ['go', 'fade', 'seam', 'wheel'],
  inside: ['slant', 'dig', 'post', 'skinny_post', 'glance'],
  outside: ['out', 'corner', 'speed_out', 'sail'],
  returning: ['curl', 'hitch', 'comeback', 'stop'],
  crossing: ['drag', 'shallow_cross', 'deep_cross', 'over'],
  double: ['sluggo', 'post_corner', 'corner_post', 'out_and_up'],
  backfield: ['swing', 'texas', 'angle', 'flat', 'check_release'],
  situational: ['option', 'choice', 'whip', 'pivot', 'sit', 'screen'],
};
const LEFT = { id: 'X', align: { dx: -0.5, dy: 12 }, onLine: true };
const RIGHT = { id: 'Z', align: { dx: -0.5, dy: -12 }, onLine: true };
const BACK_C = { id: 'RB', align: { dx: -7, dy: 0 }, onLine: false };
const BACK_L = { id: 'RB', align: { dx: -5, dy: 1.6 }, onLine: false };
const CUTS = ['sharp', 'round', 'speed'];

test('the complete SPEC route library exists with category metadata', () => {
  assert.deepEqual(ROUTE_CATEGORIES.map((c) => c.id), Object.keys(SPEC));
  let n = 0;
  for (const cat of Object.keys(SPEC)) {
    assert.deepEqual(listRoutes(cat).map((t) => t.id), SPEC[cat]);
    for (const id of SPEC[cat]) {
      assert.equal(routeCategory(id), cat);
      const t = getRouteTemplate(id);
      assert.equal(typeof t.defaultDepth, 'number');
      assert.ok(t.adjustable.includes('depth'));
      assert.ok(['inside', 'outside', 'none'].includes(t.lateral));
      n++;
    }
  }
  assert.equal(n, 36);
  assert.equal(ROUTE_IDS.length, 36);
  assert.equal(ROUTE_TEMPLATES.length, 36);
  assert.equal(getRouteTemplate('Skinny Post').id, 'skinny_post');
  assert.equal(getRouteTemplate('nope'), null);
  assert.equal(routeCategory('nope'), 'custom');
  assert.equal(routeCategory({ name: 'dig' }), 'inside');
  assert.throws(() => resolveRoute('nope', LEFT));
});

test('every template resolves to a contract Route on both sides with correct inside/outside orientation', () => {
  for (const t of ROUTE_TEMPLATES) {
    const l = resolveRoute(t.id, LEFT, { ballY: FIELD.CENTER_Y });
    const r = resolveRoute(t.id, RIGHT, { ballY: FIELD.CENTER_Y });
    for (const rt of [l, r]) {
      assert.equal(rt.name, t.id);
      assert.ok(rt.points.length >= 1, t.id);
      assert.ok(['outside', 'inside', 'straight'].includes(rt.stem));
      assert.ok(['continue', 'settle', 'stop', 'block'].includes(rt.afterEnd));
      assert.ok(rt.releaseDelay >= 0);
      for (const p of rt.points) {
        assert.ok(Number.isFinite(p.dx) && Number.isFinite(p.dy), t.id);
        assert.ok(CUTS.includes(p.cut), `${t.id} cut ${p.cut}`);
        assert.ok(p.speed > 0 && p.speed <= 1, t.id);
        if (p.pause !== undefined) assert.ok(p.pause > 0);
      }
      assert.ok(routeLength(rt) > 1, t.id);
      // no zero-length legs
      let px = 0, py = 0;
      for (const p of rt.points) { assert.ok(Math.hypot(p.dx - px, p.dy - py) > 0.3, `${t.id} degenerate leg`); px = p.dx; py = p.dy; }
    }
    // exact mirror symmetry between the two sides
    assert.deepEqual(mirrorRoute(l), r, t.id);
    const endL = l.points[l.points.length - 1];
    const endR = r.points[r.points.length - 1];
    // LEFT player (dy > 0): inside is -dy, outside is +dy. RIGHT player: the opposite.
    if (t.lateral === 'inside') { assert.ok(endL.dy < -0.4, `${t.id} L`); assert.ok(endR.dy > 0.4, `${t.id} R`); }
    else if (t.lateral === 'outside') { assert.ok(endL.dy > 0.5, `${t.id} L`); assert.ok(endR.dy < -0.5, `${t.id} R`); }
    else assert.ok(Math.abs(endL.dy) <= 2.5, t.id);
    if (t.hasOption) {
      assert.ok(l.option && l.option.alternatives.length >= 2, t.id);
      assert.ok(['sit_vs_zone', 'in_or_out', 'choice'].includes(l.option.kind));
      for (const alt of l.option.alternatives) for (const p of alt) assert.ok(CUTS.includes(p.cut) && Number.isFinite(p.dx + p.dy));
    } else assert.equal(l.option, null, t.id);
  }
});

test('breaks happen at the requested depth measured from the line of scrimmage', () => {
  const on = resolveRoute('dig', LEFT, { depth: 15 });
  assert.equal(on.points[0].dx, 15.5);
  assert.equal(on.points[0].dy, 0);
  assert.equal(on.points[0].cut, 'sharp');
  assert.equal(on.points[1].dx, 15.5);
  const off = resolveRoute('dig', { align: { dx: -1.5, dy: 9 }, onLine: false }, { depth: 12 });
  assert.equal(off.points[0].dx, 13.5);
  assert.equal(off.params.depth, 12);
  assert.equal(resolveRoute('dig', LEFT).params.depth, 15);
  assert.equal(resolveRoute('curl', LEFT).afterEnd, 'settle');
  assert.ok(resolveRoute('curl', LEFT).points[1].dx < resolveRoute('curl', LEFT).points[0].dx);
  assert.ok(resolveRoute('comeback', LEFT).points[1].dx < resolveRoute('comeback', LEFT).points[0].dx);
});

test('depth, width and breakAngle parameters change the geometry; deeper routes are longer', () => {
  for (const t of ROUTE_TEMPLATES) {
    const a = resolveRoute(t.id, LEFT, {});
    const b = resolveRoute(t.id, LEFT, { depth: t.defaults.depth + 4 });
    assert.notDeepEqual(a.points, b.points, `${t.id} depth`);
    if (t.adjustable.includes('width')) {
      const w = resolveRoute(t.id, { align: { dx: -1.5, dy: 6 }, onLine: false }, { width: t.defaults.width + 2 });
      const w0 = resolveRoute(t.id, { align: { dx: -1.5, dy: 6 }, onLine: false }, {});
      assert.notDeepEqual(w.points, w0.points, `${t.id} width`);
    }
    if (t.adjustable.includes('breakAngle')) {
      assert.notDeepEqual(resolveRoute(t.id, LEFT, { breakAngle: t.defaults.breakAngle - 15 }).points, a.points, `${t.id} angle`);
    }
  }
  assert.ok(routeLength(resolveRoute('dig', LEFT, { depth: 18 })) > routeLength(resolveRoute('dig', LEFT, { depth: 10 })));
  assert.ok(routeMaxDepth(resolveRoute('post', LEFT, { breakAngle: 30 })) > routeMaxDepth(resolveRoute('post', LEFT, { breakAngle: 50 })));
  assert.equal(routeLength(resolveRoute('go', LEFT, { depth: 30 })), 30.5);
  assert.equal(routeLength(null), 0);
  assert.equal(routeLength([{ dx: 3, dy: 4 }]), 5);
});

test('crossing routes actually cross the formation, from any split and on either hash', () => {
  for (const id of ['drag', 'shallow_cross', 'deep_cross', 'over']) {
    for (const dy of [18, 11, 5, -5, -11, -18]) {
      for (const ballY of [FIELD.HASH_R, FIELD.CENTER_Y, FIELD.HASH_L]) {
        const p = { align: { dx: -1.5, dy }, onLine: false };
        const r = resolveRoute(id, p, { ballY });
        const endDy = dy + r.points[r.points.length - 1].dy; // ball-frame dy at the end
        assert.ok(Math.sign(endDy) === -Math.sign(dy) && Math.abs(endDy) >= 5, `${id} from ${dy} at ${ballY}: ends ${endDy}`);
        assert.ok(routeLength(r) > Math.abs(dy) + 5);
      }
    }
  }
});

test('routes stay in bounds near the sideline and can be clamped short of the end line', () => {
  for (const t of ROUTE_TEMPLATES) {
    for (const [ballY, dy] of [[FIELD.HASH_L, 20.5], [FIELD.HASH_R, -20.5], [FIELD.HASH_L, -26], [FIELD.CENTER_Y, 24]]) {
      const p = { align: { dx: -0.5, dy }, onLine: true };
      const r = resolveRoute(t.id, p, { ballY, losX: 100 });
      const all = [r.points].concat(r.option ? r.option.alternatives : []);
      for (const pts of all) for (const q of pts) {
        const y = ballY + dy + q.dy;
        assert.ok(y >= 1 - 1e-9 && y <= FIELD.WIDTH - 1 + 1e-9, `${t.id} y=${y}`);
        assert.ok(100 - 0.5 + q.dx <= FIELD.LENGTH - 1 + 1e-9, `${t.id} x`);
      }
    }
  }
});

test('backfield routes: side option, behind-the-line starts, check-and-release delay', () => {
  assert.equal(isBackfieldAlign(BACK_C), true);
  assert.equal(isBackfieldAlign(LEFT), false);
  const sr = resolveRoute('swing', BACK_C, { side: 'R' });
  const sl = resolveRoute('swing', BACK_C, { side: 'L' });
  assert.ok(sr.points[sr.points.length - 1].dy < -8);
  assert.ok(sl.points[sl.points.length - 1].dy > 8);
  assert.deepEqual(mirrorRoute(sr), sl);
  // swing ends near the line of scrimmage: start depth 7, end at 1 yd behind LOS -> dx = +6
  assert.equal(sr.points[sr.points.length - 1].dx, 6);
  assert.ok(sr.points[0].dx < 0, 'bows backwards first');
  // offset back defaults to his own side, but can release across the formation
  assert.ok(resolveRoute('flat', BACK_L).points[1].dy > 5);
  assert.ok(resolveRoute('flat', BACK_L, { side: 'R' }).points[1].dy < -5);
  const cr = resolveRoute('check_release', BACK_L);
  assert.ok(cr.releaseDelay >= 0.5);
  assert.equal(cr.afterEnd, 'settle');
  assert.ok(resolveRoute('screen', BACK_L).releaseDelay >= 0.5);
  assert.equal(resolveRoute('screen', LEFT).releaseDelay, 0);
  assert.equal(resolveRoute('go', LEFT, { releaseDelay: 0.4 }).releaseDelay, 0.4);
  // texas / angle: out first, then back inside past the start
  for (const id of ['texas', 'angle']) {
    const r = resolveRoute(id, BACK_L);
    assert.ok(r.points[0].dy > 2 && r.points[1].dy < r.points[0].dy - 2 && r.points[1].dx > r.points[0].dx, id);
  }
  const wheel = resolveRoute('wheel', BACK_L);
  assert.ok(wheel.points[wheel.points.length - 1].dx > 25 && wheel.points[wheel.points.length - 1].dy > 6);
});

test('option routes carry alternatives that differ', () => {
  const o = resolveRoute('option', RIGHT);
  assert.equal(o.option.kind, 'in_or_out');
  const [inn, out] = o.option.alternatives;
  assert.ok(inn[inn.length - 1].dy > 2 && out[out.length - 1].dy < -2);
  assert.deepEqual(o.points, inn);
  const c = resolveRoute('choice', RIGHT);
  assert.equal(c.option.kind, 'choice');
  assert.equal(c.option.alternatives.length, 3);
  const s = resolveRoute('sit', RIGHT);
  assert.equal(s.option.kind, 'sit_vs_zone');
  assert.equal(s.afterEnd, 'settle');
  assert.ok(routeLength(s.option.alternatives[1]) > routeLength(s.option.alternatives[0]) + 5);
});

test('double moves change direction twice', () => {
  const pc = resolveRoute('post_corner', LEFT).points;
  assert.ok(pc[1].dy < 0 && pc[2].dy > 0);
  const cp = resolveRoute('corner_post', LEFT).points;
  assert.ok(cp[1].dy > 0 && cp[2].dy < 0);
  const sg = resolveRoute('sluggo', LEFT).points;
  assert.ok(sg[1].dy < -2 && sg[2].dx > 25 && Math.abs(sg[2].dy - sg[1].dy) < 1);
  const ou = resolveRoute('out_and_up', LEFT).points;
  assert.ok(ou[1].dy > 2 && ou[2].dx > 25);
  const whip = resolveRoute('whip', LEFT).points;
  assert.ok(whip[0].dy < 0 && whip[1].dy > 0 && whip[0].pause > 0);
});

test('mirrorRoute is an involution and does not mutate', () => {
  for (const t of ROUTE_TEMPLATES) {
    const r = resolveRoute(t.id, LEFT);
    const snap = JSON.stringify(r);
    const m = mirrorRoute(r);
    assert.equal(JSON.stringify(r), snap);
    assert.deepEqual(mirrorRoute(m), r, t.id);
    assert.equal(routeLength(m), routeLength(r));
  }
  assert.equal(mirrorRoute(null), null);
});

test('describeRoute gives plain English for templates, resolved routes and custom routes', () => {
  for (const t of ROUTE_TEMPLATES) {
    const d = describeRoute(t.id);
    assert.ok(d.startsWith(`${t.name}: `) && d.length > 25 && !/undefined|NaN/.test(d), d);
    const d2 = describeRoute(resolveRoute(t.id, LEFT, { depth: t.defaults.depth + 3 }));
    assert.ok(!/undefined|NaN/.test(d2), d2);
  }
  assert.match(describeRoute('dig', { depth: 18 }), /18-yard/);
  assert.match(describeRoute(resolveRoute('dig', LEFT)), /15-yard vertical stem, sharp 90-degree break inside/);
  assert.match(describeRoute(resolveRoute('check_release', BACK_L)), /Delayed release/);
  assert.match(describeRoute(resolveRoute('option', LEFT)), /Option route \(2 alternatives\)/);
  assert.match(describeRoute({ name: 'my route', points: [{ dx: 3, dy: 4 }] }), /custom route, 1 point, 5 yards long/);
  assert.equal(describeRoute(undefined), 'Unknown route.');
});
