// Camera math (world <-> screen), fits, zoom / pan, animation, insets, orientation, and the field geometry.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCamera, ROT_RIGHT, ROT_UP, ZOOM_MAX, autoOrientation, resolveOrientation, rotationFor, playBounds,
} from '../../src/ui/renderer/camera.js';
import { fieldMarks, HASH_LEN } from '../../src/ui/renderer/field.js';
import { markerRadius } from '../../src/ui/renderer/players.js';
import { FIELD } from '../../src/core/constants.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ~ ${b}`);

test('attack RIGHT: +x is screen right, the offense\'s left (+y) is screen up', () => {
  const cam = createCamera({ cx: 60, cy: 26, zoom: 10, rotation: ROT_RIGHT, vw: 800, vh: 400 });
  const c = cam.worldToScreen(60, 26);
  near(c.x, 400);
  near(c.y, 200);
  assert.ok(cam.worldToScreen(70, 26).x > c.x, 'downfield is to the right');
  near(cam.worldToScreen(70, 26).x - c.x, 100);
  near(cam.worldToScreen(70, 26).y, c.y);
  assert.ok(cam.worldToScreen(60, 36).y < c.y, '+y (offense left) is toward the top');
  near(cam.headingToScreen(0), 0);
  near(cam.headingToScreen(Math.PI / 2), -Math.PI / 2);
});

test('attack UP: +x is screen up, the offense\'s left (+y) is screen left', () => {
  const cam = createCamera({ cx: 60, cy: 26, zoom: 10, rotation: ROT_UP, vw: 400, vh: 800 });
  const c = cam.worldToScreen(60, 26);
  const down = cam.worldToScreen(70, 26);
  near(down.x, c.x, 1e-9);
  near(c.y - down.y, 100, 1e-9);
  const left = cam.worldToScreen(60, 36);
  near(c.x - left.x, 100, 1e-9);
  near(left.y, c.y, 1e-9);
  near(cam.headingToScreen(0), -Math.PI / 2);
});

test('screenToWorld inverts worldToScreen for any rotation, zoom and inset', () => {
  for (const rotation of [ROT_RIGHT, ROT_UP, 0.7, Math.PI]) {
    const cam = createCamera({ cx: 41.5, cy: 20.25, zoom: 13.7, rotation, vw: 913, vh: 517 });
    cam.setInsets({ bottom: 180, left: 20 });
    for (const [x, y] of [[0, 0], [120, 53.33], [35, 26.67], [77.7, 3.1]]) {
      const s = cam.worldToScreen(x, y);
      const w = cam.screenToWorld(s.x, s.y);
      near(w.x, x, 1e-9);
      near(w.y, y, 1e-9);
    }
    // The out parameter is filled and returned (allocation-free drawing).
    const out = { x: 0, y: 0 };
    assert.equal(cam.worldToScreen(1, 2, out), out);
    // matrix() is the same transform.
    const m = cam.matrix();
    const s = cam.worldToScreen(50, 10);
    near(m[0] * 50 + m[2] * 10 + m[4], s.x, 1e-9);
    near(m[1] * 50 + m[3] * 10 + m[5], s.y, 1e-9);
  }
});

test('fit-to-field shows the whole 120 x 53.33 field in both orientations', () => {
  for (const [vw, vh, rot] of [[1200, 600, ROT_RIGHT], [400, 800, ROT_UP], [800, 800, ROT_RIGHT]]) {
    const cam = createCamera({ vw, vh });
    cam.set(cam.frameField(rot));
    for (const [x, y] of [[0, 0], [120, 0], [0, FIELD.WIDTH], [120, FIELD.WIDTH]]) {
      const s = cam.worldToScreen(x, y);
      assert.ok(s.x >= -1e-6 && s.x <= vw + 1e-6 && s.y >= -1e-6 && s.y <= vh + 1e-6, `corner ${x},${y} visible at ${vw}x${vh}`);
    }
    // ...and it is a tight fit: one axis is filled to within the 2.5 yd pad.
    const a = cam.worldToScreen(0, 0);
    const b = cam.worldToScreen(120, FIELD.WIDTH);
    const fill = Math.max(Math.abs(b.x - a.x) / vw, Math.abs(b.y - a.y) / vh);
    assert.ok(fill > 0.9, `field fills ${(fill * 100).toFixed(0)}% of the limiting axis`);
    near(cam.cx, 60, 1e-9);
    near(cam.cy, FIELD.WIDTH / 2, 1e-9);
  }
});

test('frameRect zooms to a play area and respects insets (a mobile sheet)', () => {
  const cam = createCamera({ vw: 400, vh: 800, rotation: ROT_UP });
  const play = defaultPlay();
  const b = playBounds(play);
  assert.ok(b.x0 < play.situation.losX - 5 && b.x1 > play.situation.losX + 15, 'backfield and downfield are framed');
  assert.ok(b.x1 <= play.situation.losX + 42 && b.x0 >= -1 && b.y0 >= -1.5 && b.y1 <= FIELD.WIDTH + 1.5);
  for (const p of play.offense.players) {
    assert.ok(play.situation.losX + p.align.dx >= b.x0 && play.situation.ballY + p.align.dy >= b.y0 && play.situation.ballY + p.align.dy <= b.y1, `${p.id} inside the bounds`);
  }
  const t = cam.frameRect(b.x0, b.y0, b.x1, b.y1, 1.5, ROT_UP);
  cam.set(t);
  const full = cam.zoom;
  assert.ok(full > cam.frameField(ROT_UP).zoom * 1.05, 'portrait: the formation width limits the zoom, still closer than the whole field');
  const wide = createCamera({ vw: 1200, vh: 600 });
  assert.ok(wide.frameRect(b.x0, b.y0, b.x1, b.y1, 1.5, ROT_RIGHT).zoom > wide.frameField(ROT_RIGHT).zoom * 1.1, 'landscape: a real zoom-in');
  const inFull = cam.worldToScreen((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
  near(inFull.y, 400, 1e-6);
  assert.equal(cam.setInsets({ bottom: 300 }), true);
  assert.equal(cam.setInsets({ bottom: 300 }), false);
  cam.set(cam.frameRect(b.x0, b.y0, b.x1, b.y1, 1.5, ROT_UP));
  const mid = cam.worldToScreen((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
  near(mid.y, 250, 1e-6); // centre of the 500 px that remain visible
  assert.ok(cam.zoom <= full);
  for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y1]]) {
    const s = cam.worldToScreen(x, y);
    assert.ok(s.y >= -1e-6 && s.y <= 500 + 1e-6 && s.x >= -1e-6 && s.x <= 400 + 1e-6, 'bounds stay above the sheet');
  }
  assert.deepEqual(cam.visibleSize(), { w: 400, h: 500 });
});

test('zoomAt keeps the world point under the cursor; zoom is clamped', () => {
  for (const rotation of [ROT_RIGHT, ROT_UP]) {
    const cam = createCamera({ cx: 45, cy: 26, zoom: 9, rotation, vw: 900, vh: 500 });
    const before = cam.screenToWorld(300, 120);
    const v = cam.version;
    assert.equal(cam.zoomAt(300, 120, 1.8), true);
    near(cam.zoom, 16.2, 1e-9);
    const after = cam.screenToWorld(300, 120);
    near(after.x, before.x, 1e-9);
    near(after.y, before.y, 1e-9);
    assert.ok(cam.version > v);
    cam.zoomAt(300, 120, 1000);
    assert.equal(cam.zoom, ZOOM_MAX);
    assert.equal(cam.zoomAt(300, 120, 2), false, 'already at the limit');
    cam.zoomAt(300, 120, 1e-6);
    near(cam.zoom, cam.minZoom(), 1e-9);
    assert.ok(cam.minZoom() < cam.frameField(rotation).zoom, 'can zoom out a little past the whole field');
  }
});

test('panBy drags the field with the pointer in both orientations; the centre stays near the field', () => {
  const cam = createCamera({ cx: 50, cy: 26, zoom: 10, rotation: ROT_RIGHT, vw: 800, vh: 400 });
  const w = cam.screenToWorld(200, 100);
  cam.panBy(60, -30);
  const s = cam.worldToScreen(w.x, w.y);
  near(s.x, 260, 1e-9);
  near(s.y, 70, 1e-9);
  near(cam.cx, 44, 1e-9);
  near(cam.cy, 23, 1e-9);
  assert.equal(cam.panBy(0, 0), false);
  const up = createCamera({ cx: 50, cy: 26, zoom: 10, rotation: ROT_UP, vw: 400, vh: 800 });
  const w2 = up.screenToWorld(100, 300);
  up.panBy(-40, 55);
  const s2 = up.worldToScreen(w2.x, w2.y);
  near(s2.x, 60, 1e-9);
  near(s2.y, 355, 1e-9);
  cam.panBy(1e6, 1e6);
  assert.ok(cam.cx >= -5 && cam.cy <= FIELD.WIDTH + 5 && cam.cy >= -5);
});

test('animateTo eases to the target, takes the short way round, and manual input cancels it', () => {
  const cam = createCamera({ cx: 20, cy: 10, zoom: 6, rotation: ROT_RIGHT, vw: 800, vh: 400 });
  cam.animateTo({ cx: 60, cy: 26, zoom: 12, rotation: ROT_UP }, 400, 1000);
  assert.equal(cam.isAnimating(), true);
  assert.equal(cam.update(1000), true);
  near(cam.cx, 20, 1e-9);
  assert.equal(cam.update(1200), true);
  near(cam.cx, 40, 1e-9);
  near(cam.zoom, Math.sqrt(6 * 12), 1e-9); // geometric midpoint
  near(cam.rotation, ROT_UP / 2, 1e-9);
  const quarter = createCamera({ cx: 20, zoom: 6 });
  quarter.animateTo({ cx: 60 }, 400, 0);
  quarter.update(100);
  assert.ok(quarter.cx < 20 + 40 * 0.25, 'ease-in: slower than linear at the start');
  assert.equal(cam.update(1400), false);
  assert.deepEqual(cam.snapshot(), { cx: 60, cy: 26, zoom: 12, rotation: ROT_UP });
  assert.equal(cam.update(2000), false);
  // ms = 0 jumps.
  cam.animateTo({ cx: 30 }, 0, 0);
  assert.equal(cam.isAnimating(), false);
  assert.equal(cam.cx, 30);
  // A pan / zoom during an animation takes over.
  cam.animateTo({ cx: 90 }, 400, 0);
  cam.panBy(10, 0);
  assert.equal(cam.isAnimating(), false);
  // -170 deg -> +170 deg goes through 180, not the long way.
  const spin = createCamera({ rotation: (-170 * Math.PI) / 180 });
  spin.animateTo({ rotation: (170 * Math.PI) / 180 }, 100, 0);
  spin.update(50);
  assert.ok(Math.abs(Math.abs(spin.rotation) - Math.PI) < 1e-9);
});

test('centerOn (follow mode) lerps toward the target and reports whether anything moved', () => {
  const cam = createCamera({ cx: 40, cy: 20, zoom: 10 });
  assert.equal(cam.centerOn(50, 30, 0.5), true);
  near(cam.cx, 45);
  near(cam.cy, 25);
  cam.centerOn(50, 30);
  assert.deepEqual([cam.cx, cam.cy], [50, 30]);
  const v = cam.version;
  assert.equal(cam.centerOn(50, 30), false);
  assert.equal(cam.version, v, 'no version bump = the cached field layer is re-used');
});

test('version changes exactly when the picture would', () => {
  const cam = createCamera({ vw: 800, vh: 400 });
  const v0 = cam.version;
  cam.set({ cx: cam.cx, cy: cam.cy });
  assert.equal(cam.version, v0);
  assert.equal(cam.setViewport(800, 400), false);
  assert.equal(cam.version, v0);
  assert.equal(cam.setViewport(900, 400), true);
  assert.ok(cam.version > v0);
});

test('orientation: portrait screens attack up, landscape right, with a user override', () => {
  assert.equal(autoOrientation(412, 700), 'up');
  assert.equal(autoOrientation(1100, 500), 'right');
  assert.equal(autoOrientation(600, 600), 'right');
  assert.equal(resolveOrientation('auto', 412, 700), 'up');
  assert.equal(resolveOrientation('right', 412, 700), 'right');
  assert.equal(resolveOrientation('up', 1100, 500), 'up');
  assert.equal(rotationFor('up'), ROT_UP);
  assert.equal(rotationFor('right'), ROT_RIGHT);
});

test('field geometry: 5-yd lines, 1-yd ticks at the NFL hashes and sidelines, numbers 10..50..10 with arrows', () => {
  const m = fieldMarks();
  assert.equal(m.yardLines.length, 21);
  assert.deepEqual([m.yardLines[0].x, m.yardLines[20].x], [10, 110]);
  assert.deepEqual(m.yardLines.filter((l) => l.goal).map((l) => l.x), [10, 110]);
  assert.ok(m.yardLines.every((l, i) => l.x === 10 + i * 5));
  assert.equal(m.ticks.length, 80);
  assert.ok(m.ticks.every((x) => (x - 10) % 5 !== 0 && x > 10 && x < 110));
  assert.equal(m.tickRows.length, 4);
  const mids = m.tickRows.map((r) => (r.y0 + r.y1) / 2);
  near(mids[1], FIELD.HASH_R, 1e-9);
  near(mids[2], FIELD.HASH_L, 1e-9);
  near(FIELD.HASH_R, 23.583, 1e-3);
  near(FIELD.HASH_L, 29.75, 1e-3);
  assert.ok(mids[0] < 1 && mids[3] > FIELD.WIDTH - 1, 'sideline tick rows');
  for (const r of m.tickRows) near(r.y1 - r.y0, HASH_LEN, 1e-9);
  assert.deepEqual(m.numbers.map((n) => n.value), [10, 20, 30, 40, 50, 40, 30, 20, 10]);
  assert.deepEqual(m.numbers.map((n) => n.x), [20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.deepEqual(m.numbers.map((n) => n.toward), [-1, -1, -1, -1, 0, 1, 1, 1, 1], 'arrows point at the nearer goal line; none at midfield');
  assert.equal(m.numberRows.length, 2);
  assert.notEqual(m.numberRows[0].flip, m.numberRows[1].flip, 'the two rows face opposite sidelines');
  assert.ok(m.numberRows[0].y > 8 && m.numberRows[0].y < 13 && m.numberRows[1].y > FIELD.WIDTH - 13 && m.numberRows[1].y < FIELD.WIDTH - 8);
});

test('marker radius scales with zoom but stays readable', () => {
  assert.equal(markerRadius(1), 6.5);
  assert.equal(markerRadius(10), 8);
  assert.equal(markerRadius(60), 15);
  assert.ok(markerRadius(12) > markerRadius(9));
});
