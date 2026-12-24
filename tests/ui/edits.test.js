// Design-mode edits: pure functions of a draft play, exercised directly and through the store (undo checkpoints).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID_STEP, OFF_MAX_DX, DEF_MIN_DX, snapTo, canRunRoute, movePlayer, resetDefenderSpot, moveRoutePoint, insertRoutePoint,
  deleteRoutePoint, clearRoute, setRoutePointCut, setRoute, alignmentGuides, pickNearest,
} from '../../src/ui/editor/edits.js';
import { createStore, actions } from '../../src/ui/store.js';
import { nudgeFor } from '../../src/ui/shortcuts.js';
import { createCamera, ROT_RIGHT, ROT_UP } from '../../src/ui/renderer/camera.js';
import { routeWorldPoints } from '../../src/ui/renderer/basicOverlays.js';
import { defaultPlay, validatePlay } from '../../src/offense/playbuilder.js';
import { applyDefense } from '../../src/defense/coverages.js';
import { runPlay } from '../../src/sim/engine.js';
import { FIELD } from '../../src/core/constants.js';

const O = (play, id) => play.offense.players.find((p) => p.id === id);
const D = (play, id) => play.defense.players.find((p) => p.id === id);

test('snapTo: half-yard grid, or 0.01 yd rounding without a grid', () => {
  assert.equal(GRID_STEP, 0.5);
  assert.equal(snapTo(3.26, 0.5), 3.5);
  assert.equal(snapTo(3.24, 0.5), 3);
  assert.equal(snapTo(-7.74, 0.5), -7.5);
  assert.equal(snapTo(3.2449, 0), 3.24);
  assert.ok(Object.is(snapTo(-0.001, 0.5), 0), 'no negative zero');
});

test('movePlayer (offense): writes align, snaps, keeps him behind the line and in bounds, re-derives onLine', () => {
  const play = defaultPlay();
  const z = O(play, 'Z');
  const out = movePlayer(play, 'Z', -3.26, -12.12, { snap: GRID_STEP });
  assert.deepEqual(out, { dx: -3.5, dy: -12 });
  assert.equal(z.align, out);
  assert.equal(z.onLine, false);
  movePlayer(play, 'Z', -0.6, -12, { snap: GRID_STEP });
  assert.equal(z.onLine, true);
  // Nobody lines up in the neutral zone or beyond it.
  assert.equal(movePlayer(play, 'Z', 6, -12, { snap: GRID_STEP }).dx, OFF_MAX_DX);
  assert.equal(movePlayer(play, 'Z', -60, -12, { snap: 0 }).dx, -15);
  // Sidelines: one yard inside.
  const right = movePlayer(play, 'Z', -1, -500, { snap: 0 });
  assert.ok(Math.abs(play.situation.ballY + right.dy - 1) < 0.011);
  const left = movePlayer(play, 'Z', -1, 500, { snap: 0 });
  assert.ok(Math.abs(play.situation.ballY + left.dy - (FIELD.WIDTH - 1)) < 0.011);
  assert.equal(movePlayer(play, 'NOBODY', 0, 0), null);
  // Without snapping the position is kept to the hundredth.
  assert.deepEqual(movePlayer(play, 'Z', -2.337, 4.111, { snap: 0 }), { dx: -2.34, dy: 4.11 });
});

test('movePlayer (defense): stored as alignOverrides and honoured by applyDefense; reset removes it', () => {
  const play = defaultPlay();
  const before = { ...D(play, 'FS').align };
  const out = movePlayer(play, 'FS', 18.2, 3.3, { snap: GRID_STEP });
  assert.deepEqual(out, { dx: 18, dy: 3.5 });
  assert.deepEqual(play.defense.alignOverrides, { FS: { dx: 18, dy: 3.5 } });
  assert.deepEqual(D(play, 'FS').align, before, 'the defender himself is only moved by applyDefense');
  applyDefense(play);
  assert.deepEqual(D(play, 'FS').align, { dx: 18, dy: 3.5 });
  assert.equal(movePlayer(play, 'FS', -4, 0, { snap: 0 }).dx, DEF_MIN_DX, 'a defender cannot cross the line');
  assert.deepEqual(validatePlay(play), []);
  assert.equal(resetDefenderSpot(play, 'FS'), true);
  assert.equal(play.defense.alignOverrides, undefined);
  assert.equal(resetDefenderSpot(play, 'FS'), false);
  applyDefense(play);
  assert.deepEqual(D(play, 'FS').align, before);
});

test('route points: move, insert, delete, cut - an edited route stops being the template', () => {
  const play = defaultPlay();
  const z = O(play, 'Z');
  const n = z.route.points.length;
  assert.ok(n >= 2 && z.route.name === 'dig');
  const moved = moveRoutePoint(play, 'Z', n - 1, 14.3, 9.8, { snap: GRID_STEP });
  assert.deepEqual([moved.dx, moved.dy], [14.5, 10]);
  assert.equal(z.route.points[n - 1], moved);
  assert.equal(z.route.params, undefined);
  assert.equal(moveRoutePoint(play, 'Z', 99, 0, 0), null);
  assert.equal(moveRoutePoint(play, 'LT', 0, 0, 0), null, 'a blocker has no route');
  assert.equal(moveRoutePoint(play, 'FS', 0, 0, 0), null, 'defenders have no routes');
  // A point cannot leave the field.
  const far = moveRoutePoint(play, 'Z', n - 1, 500, 500, { snap: 0 });
  assert.ok(play.situation.losX + z.align.dx + far.dx <= FIELD.LENGTH - 0.5 + 0.011);
  assert.ok(play.situation.ballY + z.align.dy + far.dy <= FIELD.WIDTH - 0.5 + 0.011);
  const at = insertRoutePoint(play, 'Z', 1, { dx: 6.2, dy: 0.2, cut: 'round' }, { snap: GRID_STEP });
  assert.equal(at, 1);
  assert.equal(z.route.points.length, n + 1);
  assert.deepEqual(z.route.points[1], { dx: 6, dy: 0, cut: 'round', speed: 1 });
  assert.equal(insertRoutePoint(play, 'Z', 999, { dx: 20, dy: 0, cut: 'bogus' }), n + 1, 'index is clamped: appended');
  assert.equal(z.route.points[n + 1].cut, 'sharp');
  assert.equal(insertRoutePoint(play, 'C', 0, { dx: 1, dy: 1 }), -1);
  assert.equal(setRoutePointCut(play, 'Z', 0, 'speed'), true);
  assert.equal(z.route.points[0].cut, 'speed');
  assert.equal(setRoutePointCut(play, 'Z', 0, 'speed'), false, 'unchanged');
  assert.equal(setRoutePointCut(play, 'Z', 0, 'wiggle'), false);
  assert.equal(deleteRoutePoint(play, 'Z', 1), true);
  assert.equal(z.route.points.length, n + 1);
  assert.equal(deleteRoutePoint(play, 'Z', 50), false);
  assert.deepEqual(validatePlay(play), []);
});

test('deleting the last point removes the route: the player blocks and leaves the progression', () => {
  const play = defaultPlay();
  const x = O(play, 'X');
  assert.ok(play.offense.qb.progression.some((r) => r.targetId === 'X'));
  while (x.route && x.route.points.length > 1) deleteRoutePoint(play, 'X', 0);
  assert.equal(deleteRoutePoint(play, 'X', 0), true);
  assert.equal(x.route, null);
  assert.equal(x.role, 'block');
  assert.deepEqual(x.block, { rule: 'auto' });
  assert.equal(play.offense.qb.progression.some((r) => r.targetId === 'X'), false);
  assert.equal(clearRoute(play, 'X'), false);
  assert.deepEqual(validatePlay(play), []);
  const out = runPlay(play, { seed: 3, record: 'light' });
  assert.ok(out.result && out.result.outcome, 'the edited play still simulates');
});

test('setRoute (draw-route tool): a hand-drawn route makes a blocker a receiver in the progression', () => {
  const play = defaultPlay();
  assert.equal(canRunRoute(O(play, 'LT')), false);
  assert.equal(canRunRoute(O(play, 'QB')), false);
  assert.equal(canRunRoute(O(play, 'Y')), true);
  assert.equal(setRoute(play, 'LT', [{ dx: 5, dy: 0 }]), false);
  assert.equal(setRoute(play, 'Y', []), false);
  clearRoute(play, 'Y');
  assert.equal(setRoute(play, 'Y', [{ dx: 6.2, dy: 0.1 }, { dx: 12, dy: -6.3, cut: 'round' }], { snap: GRID_STEP }), true);
  const y = O(play, 'Y');
  assert.equal(y.route.name, 'custom');
  assert.deepEqual(y.route.points, [{ dx: 6, dy: 0, cut: 'sharp', speed: 1 }, { dx: 12, dy: -6.5, cut: 'round', speed: 1 }]);
  assert.equal(y.role, 'route');
  assert.equal(y.block, null);
  const prog = play.offense.qb.progression;
  const iy = prog.findIndex((r) => r.targetId === 'Y');
  const cd = prog.findIndex((r) => r.kind === 'checkdown');
  assert.ok(iy >= 0, 'joined the progression');
  if (cd >= 0) assert.ok(iy < cd, 'ahead of the checkdown');
  // Redrawing does not add him twice; a check-release back keeps his protection duty.
  setRoute(play, 'Y', [{ dx: 3, dy: 3 }]);
  assert.equal(prog.filter((r) => r.targetId === 'Y').length, 1);
  const rb = O(play, 'RB');
  if (rb.role === 'check_release') {
    setRoute(play, 'RB', [{ dx: 2, dy: 6 }]);
    assert.equal(rb.role, 'check_release');
  }
  assert.deepEqual(validatePlay(play), []);
  const out = runPlay(play, { seed: 11, record: 'light' });
  assert.ok(out.result && out.result.outcome);
});

test('routeWorldPoints: the alignment spot followed by the route points in field coordinates', () => {
  const play = defaultPlay();
  const z = O(play, 'Z');
  const pts = routeWorldPoints(play, z);
  assert.equal(pts.length, z.route.points.length + 1);
  assert.deepEqual([pts[0].x, pts[0].y], [play.situation.losX + z.align.dx, play.situation.ballY + z.align.dy]);
  const last = z.route.points[z.route.points.length - 1];
  assert.ok(Math.abs(pts[pts.length - 1].x - (pts[0].x + last.dx)) < 1e-9);
  assert.ok(Math.abs(pts[pts.length - 1].y - (pts[0].y + last.dy)) < 1e-9);
});

test('alignmentGuides: team-mates at the same depth / lateral position', () => {
  const play = defaultPlay();
  const lg = O(play, 'LG');
  const g = alignmentGuides(play, 'LG', lg.align.dx, lg.align.dy);
  assert.ok(g.depth.includes('C') && g.depth.includes('RG'), 'the interior line shares a depth');
  assert.equal(g.depth.includes('LG'), false);
  const c = O(play, 'C');
  const g2 = alignmentGuides(play, 'RB', -5, c.align.dy);
  assert.ok(g2.lateral.includes('C'));
  assert.deepEqual(alignmentGuides(play, 'ZZ', 0, 0), { depth: [], lateral: [] });
  const d = alignmentGuides(play, 'CB1', D(play, 'CB2').align.dx, 0);
  assert.ok(d.depth.includes('CB2') && !d.depth.includes('X'), 'defenders are guided against defenders');
});

test('pickNearest: nearest item inside its radius; touch radius >= 22 px picks what a mouse would miss', () => {
  const items = [{ x: 100, y: 100, id: 'a' }, { x: 130, y: 100, id: 'b' }, { x: 300, y: 300, id: 'c', r: 60 }];
  assert.equal(pickNearest(items, 104, 100, 12).id, 'a');
  assert.equal(pickNearest(items, 118, 100, 22).id, 'b');
  assert.equal(pickNearest(items, 115, 100, 12), null);
  assert.equal(pickNearest(items, 115, 100, 22).id, 'a', 'ties go to the earlier item');
  assert.equal(pickNearest(items, 121, 115, 12), null);
  assert.equal(pickNearest(items, 121, 115, 22).id, 'b');
  assert.equal(pickNearest(items, 345, 300, 10).id, 'c', 'per-item radius');
  assert.equal(pickNearest([], 0, 0, 22), null);
});

test('through the store: a multi-step drag is one undo checkpoint and the defense re-aligns once per step', () => {
  const store = createStore();
  const p0 = store.getState().play;
  const start = O(p0, 'H').align; // the slot is off the line: moving him back keeps seven on it
  for (let i = 1; i <= 8; i++) {
    store.dispatch(actions.updatePlay((d) => { movePlayer(d, 'H', start.dx - i * 0.5, start.dy + i * 0.5, { snap: GRID_STEP }); }, { coalesce: 'move:H:1' }));
  }
  store.dispatch(actions.endGesture());
  const s = store.getState();
  assert.deepEqual(O(s.play, 'H').align, { dx: snapTo(start.dx - 4, GRID_STEP), dy: snapTo(start.dy + 4, GRID_STEP) });
  assert.equal(s.history.undo.length, 1);
  assert.deepEqual(validatePlay(s.play), []);
  store.dispatch(actions.undo());
  assert.equal(store.getState().play, p0);
  // Dragging a defender: the override survives later offensive edits and a coverage change.
  store.dispatch(actions.updatePlay((d) => { movePlayer(d, 'SS', 9, 4, { snap: GRID_STEP }); }));
  store.dispatch(actions.updatePlay((d) => { movePlayer(d, 'Z', -1, -14, { snap: GRID_STEP }); }));
  assert.deepEqual(D(store.getState().play, 'SS').align, { dx: 9, dy: 4 });
  store.dispatch(actions.setCoverage('tampa2'));
  assert.deepEqual(D(store.getState().play, 'SS').align, { dx: 9, dy: 4 });
});

test('keyboard nudge moves the player in the direction of the arrow ON SCREEN for either orientation', () => {
  const right = createCamera({ rotation: ROT_RIGHT });
  assert.deepEqual(nudgeFor('ArrowRight', right, 0.5), { dx: 0.5, dy: 0 });
  assert.deepEqual(nudgeFor('ArrowLeft', right, 0.5), { dx: -0.5, dy: 0 });
  assert.deepEqual(nudgeFor('ArrowUp', right, 0.5), { dx: 0, dy: 0.5 });
  assert.deepEqual(nudgeFor('ArrowDown', right, 0.5), { dx: 0, dy: -0.5 });
  const up = createCamera({ rotation: ROT_UP });
  const n = (k) => { const r = nudgeFor(k, up, 1); return [r.dx + 0, r.dy + 0]; };
  assert.deepEqual(n('ArrowUp'), [1, 0]);
  assert.deepEqual(n('ArrowDown'), [-1, 0]);
  assert.deepEqual(n('ArrowLeft'), [0, 1]);
  assert.deepEqual(n('ArrowRight'), [0, -1]);
});
