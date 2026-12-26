// Offense designer, editor actions: each pure helper (src/ui/features/offense/edits.js) must leave a play the engine
// accepts (validatePlay) and must change what the simulation records.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as E from '../../src/ui/features/offense/edits.js';
import { clonePlay, validatePlay } from '../../src/offense/playbuilder.js';
import { ROUTE_IDS, getRouteTemplate } from '../../src/offense/routes.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { MOTION_IDS } from '../../src/offense/motion.js';
import { checkFormation } from '../../src/offense/legality.js';
import { createStore, actions } from '../../src/ui/store.js';
import { FIELD } from '../../src/core/constants.js';
import { BASE, MANY_SEEDS, O, edit, playVs, assertEditChangesSim as changes } from './helpers.mjs';

// ---------------------------------------------------------------------------------------------------------------
// 1. Route editor
// ---------------------------------------------------------------------------------------------------------------

test('preset route: every one of the 36 library routes gives a valid play, for a receiver and for the back', () => {
  assert.equal(ROUTE_IDS.length, 36);
  for (const id of ROUTE_IDS) {
    for (const who of ['Z', 'RB', 'X']) {
      const { play, out } = edit(BASE, (d) => E.applyPresetRoute(d, who, id));
      assert.ok(out && out.name === id, `${who} ${id}`);
      assert.deepEqual(validatePlay(play), [], `${who} ${id} valid`);
      assert.ok(play.offense.qb.progression.some((r) => r.targetId === who), `${who} is in the read order`);
      for (const q of O(play, who).route.points) {
        const y = play.situation.ballY + O(play, who).align.dy + q.dy;
        assert.ok(y > 0 && y < FIELD.WIDTH, `${who} ${id} stays in bounds`);
      }
    }
  }
  assert.equal(E.applyPresetRoute(clonePlay(BASE), 'Z', 'nope'), null);
  assert.equal(E.applyPresetRoute(clonePlay(BASE), 'LT', 'go'), null, 'a lineman cannot be given a route');
  assert.equal(E.applyPresetRoute(clonePlay(BASE), 'QB', 'go'), null);
});

test('preset route changes the simulation; roles follow the route', () => {
  const p = changes('Z dig -> post', BASE, (d) => E.applyPresetRoute(d, 'Z', 'post'));
  assert.equal(O(p, 'Z').route.name, 'post');
  assert.equal(O(p, 'Z').role, 'route');
  const sw = changes('RB swing', BASE, (d) => E.applyPresetRoute(d, 'RB', 'swing'));
  assert.equal(O(sw, 'RB').role, 'check_release', 'a check-release back keeps checking first');
  // a blocker given a route becomes a receiver and joins the progression ahead of the checkdown
  const blk = edit(BASE, (d) => E.setRole(d, 'Y', 'block')).play;
  assert.ok(!blk.offense.qb.progression.some((r) => r.targetId === 'Y'));
  const back = changes('blocker gets a route', blk, (d) => E.applyPresetRoute(d, 'Y', 'corner'));
  assert.equal(O(back, 'Y').role, 'route');
  assert.equal(O(back, 'Y').block, null);
  const prog = back.offense.qb.progression;
  assert.ok(prog.findIndex((r) => r.targetId === 'Y') < prog.findIndex((r) => r.kind === 'checkdown'));
  const cr = edit(BASE, (d) => E.applyPresetRoute(d, 'Y', 'check_release')).play;
  assert.equal(O(cr, 'Y').role, 'check_release');
  assert.deepEqual(O(cr, 'Y').block, { rule: 'auto' });
});

test('route parameters: depth, width and break angle re-shape a library route and keep its settings', () => {
  const p = changes('dig at 12', BASE, (d) => E.setRouteParams(d, 'Z', { depth: 12 }));
  assert.equal(O(p, 'Z').route.params.depth, 12);
  assert.equal(O(p, 'Z').align.dx + O(p, 'Z').route.points[0].dx, 12, 'the break is 12 yards past the line');
  changes('dig 8 wide', BASE, (d) => E.setRouteParams(d, 'Z', { width: 8 }));
  changes('dig angle 60', BASE, (d) => E.setRouteParams(d, 'Z', { breakAngle: 60 }));
  // release delay / stem / after-end survive a re-shape
  const pre = edit(BASE, (d) => { E.setReleaseDelay(d, 'Z', 0.4); E.setRouteStem(d, 'Z', 'inside'); E.setRouteAfterEnd(d, 'Z', 'settle'); }).play;
  const post = edit(pre, (d) => E.setRouteParams(d, 'Z', { depth: 10 })).play;
  assert.equal(O(post, 'Z').route.releaseDelay, 0.4);
  assert.equal(O(post, 'Z').route.stem, 'inside');
  assert.equal(O(post, 'Z').route.afterEnd, 'settle');
  // the back's route stays on the side the concept released it to
  const rb = O(BASE, 'RB');
  const side = Math.sign(rb.route.points[rb.route.points.length - 1].dy);
  const rb2 = edit(BASE, (d) => E.setRouteParams(d, 'RB', { width: 9 })).play;
  assert.equal(Math.sign(O(rb2, 'RB').route.points[1].dy), side);
  assert.equal(E.inferRouteSide(BASE, rb), side > 0 ? 'L' : 'R');
  // limits, no-ops and custom routes
  assert.equal(E.setRouteParams(clonePlay(BASE), 'Z', { depth: 15 }), false, 'same value = no change');
  const big = edit(BASE, (d) => E.setRouteParams(d, 'Z', { depth: 999 })).play;
  assert.equal(O(big, 'Z').route.params.depth, E.PARAM_LIMITS.depth.max);
  const custom = edit(BASE, (d) => E.setRoutePoint(d, 'Z', 1, { lateral: 9 })).play;
  assert.equal(E.isTemplateRoute(O(custom, 'Z').route), false);
  assert.equal(E.setRouteParams(clonePlay(custom), 'Z', { depth: 9 }), false);
});

test('waypoint editing: depth / lateral, cut type, speed and pause all reach the route runner', () => {
  const p = changes('move waypoint', BASE, (d) => E.setRoutePoint(d, 'Z', 1, { depth: 18, lateral: 12 }));
  const z = O(p, 'Z');
  assert.equal(z.align.dx + z.route.points[1].dx, 18);
  assert.equal(z.route.points[1].dy, 12);
  assert.equal(z.route.params, undefined, 'a hand-shaped route is no longer the template');
  for (const cut of E.CUT_IDS) {
    if (cut === O(BASE, 'Z').route.points[0].cut) continue;
    const c = changes(`cut ${cut}`, BASE, (d) => E.setRoutePoint(d, 'Z', 0, { cut }));
    assert.equal(O(c, 'Z').route.points[0].cut, cut);
    assert.ok(O(c, 'Z').route.params, 'changing a cut keeps the template');
  }
  changes('leg speed', BASE, (d) => E.setRoutePoint(d, 'Z', 0, { speed: 0.6 }));
  const ps = changes('pause at the break', BASE, (d) => E.setRoutePoint(d, 'Z', 0, { pause: 0.5 }));
  assert.equal(O(ps, 'Z').route.points[0].pause, 0.5);
  const un = edit(ps, (d) => E.setRoutePoint(d, 'Z', 0, { pause: 0 })).play;
  assert.equal('pause' in O(un, 'Z').route.points[0], false);
  // clamps
  const far = edit(BASE, (d) => E.setRoutePoint(d, 'Z', 1, { lateral: -500, depth: 500 })).play;
  const q = O(far, 'Z').route.points[1];
  assert.ok(far.situation.ballY + O(far, 'Z').align.dy + q.dy >= 0.49);
  assert.ok(far.situation.losX + O(far, 'Z').align.dx + q.dx <= FIELD.LENGTH - 0.5);
  assert.deepEqual(validatePlay(far), []);
  assert.equal(O(edit(BASE, (d) => E.setRoutePoint(d, 'Z', 0, { speed: 0 })).play, 'Z').route.points[0].speed, E.POINT_SPEED_MIN);
  assert.equal(E.setRoutePoint(clonePlay(BASE), 'Z', 9, { depth: 3 }), false);
  assert.equal(E.setRoutePoint(clonePlay(BASE), 'Z', 0, { cut: 'zigzag' }), false);
  assert.equal(E.setRoutePoint(clonePlay(BASE), 'LT', 0, { depth: 3 }), false);
});

test('add / remove waypoint', () => {
  const a = changes('add waypoint', BASE, (d) => E.addRoutePoint(d, 'X'), { seeds: MANY_SEEDS });
  assert.equal(O(a, 'X').route.points.length, O(BASE, 'X').route.points.length + 1);
  const r = changes('remove waypoint', BASE, (d) => E.removeRoutePoint(d, 'H', 0));
  assert.equal(O(r, 'H').route.points.length, 2);
  const one = edit(BASE, (d) => { E.removeRoutePoint(d, 'Z', 0); }).play;
  assert.equal(E.removeRoutePoint(clonePlay(one), 'Z', 0), false, 'a route keeps at least one point');
  assert.equal(E.addRoutePoint(clonePlay(BASE), 'LT'), -1);
});

test('release delay, stem and after-the-route behaviour', () => {
  const d = changes('release delay', BASE, (p) => E.setReleaseDelay(p, 'Z', 0.6));
  assert.equal(O(d, 'Z').route.releaseDelay, 0.6);
  assert.equal(O(edit(BASE, (p) => E.setReleaseDelay(p, 'Z', 99)).play, 'Z').route.releaseDelay, E.RELEASE_DELAY_MAX);
  assert.equal(E.setReleaseDelay(clonePlay(BASE), 'Z', 0), false);
  // for the check-release back the delay is his check time
  changes('check time', BASE, (p) => E.setReleaseDelay(p, 'RB', 2.5));
  for (const stem of ['inside', 'outside']) changes(`stem ${stem}`, BASE, (p) => E.setRouteStem(p, 'Z', stem));
  assert.equal(E.setRouteStem(clonePlay(BASE), 'Z', 'sideways'), false);
  for (const after of E.AFTER_END_IDS) {
    if (after === O(BASE, 'Z').route.afterEnd) continue;
    changes(`after-end ${after}`, BASE, (p) => E.setRouteAfterEnd(p, 'Z', after), { seeds: MANY_SEEDS });
  }
  assert.equal(E.setRouteAfterEnd(clonePlay(BASE), 'Z', 'dance'), false);
});

test('option routes: library option on / off, and "break either way" on any route with a lateral break', () => {
  assert.deepEqual(E.optionModes(O(BASE, 'Z').route), ['off', 'either_way']);
  assert.equal(E.optionModeOf(O(BASE, 'Z').route), 'off');
  const narrow = edit(BASE, (d) => E.setRouteParams(d, 'Z', { width: 6 })).play;
  const ew = changes('either way', narrow, (d) => E.setRouteOption(d, 'Z', 'either_way'));
  const opt = O(ew, 'Z').route.option;
  assert.equal(opt.kind, 'in_or_out');
  assert.equal(opt.alternatives.length, 2);
  assert.deepEqual(opt.alternatives[0], O(ew, 'Z').route.points, 'alternative 1 is the route as drawn');
  assert.equal(opt.alternatives[1][1].dy, -O(ew, 'Z').route.points[1].dy, 'alternative 2 is the mirrored break');
  assert.equal(E.optionModeOf(O(ew, 'Z').route), 'either_way');
  // near the sideline the mirrored break is cut short so he stays in bounds
  const wide = edit(BASE, (d) => E.setRouteOption(d, 'Z', 'either_way')).play;
  const wz = O(wide, 'Z');
  assert.ok(wide.situation.ballY + wz.align.dy + wz.route.option.alternatives[1][1].dy >= 0.49);
  assert.deepEqual(validatePlay(wide), []);
  changes('either way -> off', ew, (d) => E.setRouteOption(d, 'Z', 'off'));

  const lib = edit(BASE, (d) => E.applyPresetRoute(d, 'H', 'option')).play;
  assert.equal(E.optionModeOf(O(lib, 'H').route), 'template');
  assert.deepEqual(E.optionModes(O(lib, 'H').route), ['off', 'template', 'either_way']);
  const off = changes('library option off', lib, (d) => E.setRouteOption(d, 'H', 'off'));
  assert.equal(O(off, 'H').route.option, null);
  // re-shaping keeps it off; switching it back on restores the template's alternatives
  const re = edit(off, (d) => E.setRouteParams(d, 'H', { depth: 8 })).play;
  assert.equal(O(re, 'H').route.option, null);
  const on = changes('library option on', off, (d) => E.setRouteOption(d, 'H', 'template'));
  assert.deepEqual(O(on, 'H').route.option, O(lib, 'H').route.option);
  // a vertical route has no lateral break to mirror
  assert.deepEqual(E.optionModes(O(edit(BASE, (d) => E.applyPresetRoute(d, 'Z', 'go')).play, 'Z').route), ['off']);
  assert.equal(E.setRouteOption(clonePlay(BASE), 'Z', 'template'), false);
  assert.equal(E.setRouteOption(clonePlay(BASE), 'Z', 'off'), false);
});

test('mirror route, copy route and clear route', () => {
  const m = changes('mirror route', BASE, (d) => E.mirrorPlayerRoute(d, 'X'));
  assert.equal(O(m, 'X').route.points[1].dy, -O(BASE, 'X').route.points[1].dy);
  assert.equal(O(m, 'X').route.name, 'comeback_mirrored');
  assert.equal(O(m, 'X').route.params, undefined);
  const mm = edit(m, (d) => E.mirrorPlayerRoute(d, 'X')).play;
  assert.equal(O(mm, 'X').route.name, 'comeback');
  assert.deepEqual(O(mm, 'X').route.points, O(BASE, 'X').route.points, 'mirroring twice restores the shape');
  // a mirrored break that would leave the field is cut short at the sideline
  const mz = changes('mirror toward the sideline', BASE, (d) => E.mirrorPlayerRoute(d, 'Z'));
  assert.ok(mz.situation.ballY + O(mz, 'Z').align.dy + O(mz, 'Z').route.points[1].dy >= 0.49);

  // Z (right) -> X (left): mirrored automatically so the dig still breaks toward the ball
  let res;
  const c = changes('copy route across the ball', BASE, (d) => (res = E.copyRoute(d, 'Z', 'X')));
  assert.deepEqual(res, { mirrored: true });
  assert.equal(O(c, 'X').route.name, 'dig');
  assert.ok(O(c, 'X').route.points[1].dy < 0, 'X (left side) breaks right, toward the ball');
  assert.notEqual(O(c, 'X').route, O(c, 'Z').route);
  // same side: copied as is; forced mirror
  assert.deepEqual(edit(BASE, (d) => E.copyRoute(d, 'Z', 'H')).out, { mirrored: false });
  assert.deepEqual(edit(BASE, (d) => E.copyRoute(d, 'Z', 'H', { mirror: true })).out, { mirrored: true });
  // onto the check-release back: he keeps his role
  const rb = changes('copy onto the back', BASE, (d) => E.copyRoute(d, 'H', 'RB'));
  assert.equal(O(rb, 'RB').role, 'check_release');
  // onto a blocker: he becomes a receiver in the progression
  const blk = edit(BASE, (d) => E.setRole(d, 'Y', 'block')).play;
  const y = edit(blk, (d) => E.copyRoute(d, 'H', 'Y')).play;
  assert.equal(O(y, 'Y').role, 'route');
  assert.ok(y.offense.qb.progression.some((r) => r.targetId === 'Y'));
  assert.deepEqual(validatePlay(y), []);
  assert.equal(E.copyRoute(clonePlay(BASE), 'Z', 'Z'), null);
  assert.equal(E.copyRoute(clonePlay(BASE), 'Z', 'LT'), null);
  assert.equal(E.copyRoute(clonePlay(BASE), 'LT', 'Z'), null);

  const cl = changes('clear route', BASE, (d) => E.clearPlayerRoute(d, 'Z'));
  assert.equal(O(cl, 'Z').route, null);
  assert.equal(O(cl, 'Z').role, 'block');
  assert.ok(!cl.offense.qb.progression.some((r) => r.targetId === 'Z'));
  assert.equal(E.clearPlayerRoute(clonePlay(cl), 'Z'), false);
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Concept, flip, mirror
// ---------------------------------------------------------------------------------------------------------------

test('concept on the current alignment: every concept is valid, keeps hand-moved players and changes the play', () => {
  const moved = clonePlay(BASE);
  O(moved, 'H').align = { dx: -1.5, dy: -9 };
  moved.offense.sandbox = false;
  for (const id of CONCEPT_IDS) {
    const { play, out } = edit(moved, (d) => E.applyConceptHere(d, id));
    assert.equal(out, true);
    assert.equal(play.offense.conceptId, id);
    assert.deepEqual(validatePlay(play), [], `${id} valid`);
    assert.deepEqual(O(play, 'H').align, { dx: -1.5, dy: -9 }, `${id} keeps the alignment`);
  }
  changes('dagger -> mesh', BASE, (d) => E.applyConceptHere(d, 'mesh'));
  assert.equal(E.applyConceptHere(clonePlay(BASE), 'nope'), false);
});

test('flip formation and mirror play', () => {
  const f = changes('flip formation', BASE, (d) => E.flipFormation(d));
  for (const p of BASE.offense.players) {
    if (p.pos === 'OL') continue;
    assert.equal(O(f, p.id).align.dy, p.align.dy === 0 ? 0 : -p.align.dy, `${p.id} lines up on the other side`);
    if (p.route) assert.equal(O(f, p.id).route.points[p.route.points.length - 1].dy, -p.route.points[p.route.points.length - 1].dy || 0);
  }
  assert.ok(O(f, 'LT').align.dy > 0 && O(f, 'RT').align.dy < 0, 'LT is still the left tackle');
  assert.equal(f.offense.formationId, 'gun_trips_l', 'Trips Right flipped IS Trips Left');
  assert.equal(f.offense.protection.scheme, BASE.offense.protection.scheme, 'flip keeps the protection call');
  assert.equal(checkFormation(f.offense.players, { ballY: f.situation.ballY }).legal, true);

  const m = changes('mirror play', BASE, (d) => E.mirrorPlay(d));
  assert.equal(m.offense.protection.scheme, 'half_slide_r');
  assert.notEqual(JSON.stringify(m), JSON.stringify(f));
  // twice = the original offense
  const back = edit(m, (d) => E.mirrorPlay(d)).play;
  assert.deepEqual(back.offense.players.map((p) => [p.id, p.align, p.route && p.route.points]), BASE.offense.players.map((p) => [p.id, p.align, p.route && p.route.points]));
  assert.equal(back.offense.formationId, BASE.offense.formationId);
  assert.equal(back.offense.protection.scheme, BASE.offense.protection.scheme);

  // on a hash the wide side and the boundary differ: everybody still ends up in bounds and the play is valid
  const hash = clonePlay(BASE);
  hash.situation.ballY = FIELD.HASH_L;
  O(hash, 'Z').align = { dx: -0.5, dy: -26 };
  const hf = edit(hash, (d) => E.mirrorPlay(d)).play;
  assert.deepEqual(validatePlay(hf), []);
  for (const p of hf.offense.players) assert.ok(hf.situation.ballY + p.align.dy <= FIELD.WIDTH - 2.4, `${p.id} inside the sideline`);
  assert.equal(hf.offense.formationId, 'custom', 'a hand-built alignment is not a named formation any more');
  // motion flips with its player
  const mo = edit(BASE, (d) => E.setMotion(d, 'H', 'jet')).play;
  const mf = edit(mo, (d) => E.flipFormation(d)).play;
  assert.deepEqual(O(mf, 'H').motion.points.map((q) => q.dy), O(mo, 'H').motion.points.map((q) => -q.dy));
  assert.deepEqual(validatePlay(mf), []);
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Motion
// ---------------------------------------------------------------------------------------------------------------

test('motion: every type is legal for a slot receiver, delays the snap and changes the play', () => {
  for (const type of MOTION_IDS) {
    const p = changes(`motion ${type}`, BASE, (d) => E.setMotion(d, 'H', type));
    const h = O(p, 'H');
    assert.equal(h.motion.type, type);
    assert.equal(checkFormation(p.offense.players, { ballY: p.situation.ballY }).legal, true, `${type} is legal`);
  }
  assert.equal(E.setMotion(clonePlay(BASE), 'H', 'moonwalk'), undefined);
  assert.equal(E.setMotion(clonePlay(BASE), 'H', 'none'), undefined, 'nothing to remove');
});

test('motion: snap timing, end point and removal; a library route is re-fitted to the new snap spot', () => {
  const jet = edit(BASE, (d) => E.setMotion(d, 'H', 'jet')).play;
  assert.equal(O(jet, 'H').motion.snapOnMotion, true);
  const set = changes('set before the snap', jet, (d) => E.setMotionSnap(d, 'H', false));
  assert.equal(O(set, 'H').motion.snapOnMotion, false);
  assert.equal(E.setMotionSnap(clonePlay(set), 'H', false), false);
  const end = changes('move the end of the motion', jet, (d) => E.setMotionEnd(d, 'H', { lateral: -6, depth: 2.5 }));
  assert.deepEqual(O(end, 'H').motion.points[1], { dx: -2.5, dy: -6 });
  assert.deepEqual(E.snapSpot(O(end, 'H')), { dx: -2.5, dy: -6 });
  const off = changes('remove the motion', jet, (d) => E.setMotion(d, 'H', 'none') === null);
  assert.equal(O(off, 'H').motion, null);
  assert.deepEqual(O(off, 'H').route, O(BASE, 'H').route, 'route back to its original fit');

  // across: he ends on the other side, so his shallow cross is rebuilt to break back toward the ball
  const across = edit(BASE, (d) => E.setMotion(d, 'H', 'across')).play;
  const h = O(across, 'H');
  assert.ok(E.snapSpot(h).dy > 0, 'he ends up on the left');
  assert.ok(h.route.points[h.route.points.length - 1].dy < 0, 'and now crosses to the right');
  assert.equal(h.route.name, 'shallow_cross');
  for (const q of h.route.points) {
    const y = across.situation.ballY + E.snapSpot(h).dy + q.dy;
    assert.ok(y > 0.4 && y < FIELD.WIDTH - 0.4);
  }
  // a hand-shaped route is left alone
  const custom = edit(BASE, (d) => E.setRoutePoint(d, 'H', 2, { lateral: 20 })).play;
  const cm = edit(custom, (d) => E.setMotion(d, 'H', 'shift')).play;
  assert.deepEqual(O(cm, 'H').route.points, O(custom, 'H').route.points);
  assert.equal(E.setMotionEnd(clonePlay(BASE), 'H', { lateral: 3 }), false, 'no motion to edit');
});

// ---------------------------------------------------------------------------------------------------------------
// 4. Protection
// ---------------------------------------------------------------------------------------------------------------

test('protection scheme: every scheme the line play consumes', () => {
  for (const s of E.PROTECTION_IDS) {
    if (s === BASE.offense.protection.scheme) {
      assert.equal(E.setProtectionScheme(clonePlay(BASE), s), false);
      continue;
    }
    const p = changes(`protection ${s}`, BASE, (d) => E.setProtectionScheme(d, s));
    assert.equal(p.offense.protection.scheme, s);
    assert.match(p.offense.protection.notes, /protection; blockers LT, LG, C, RG, RT, RB\./);
  }
  assert.equal(E.setProtectionScheme(clonePlay(BASE), 'zone_read'), false);
});

test('RB / TE role: route, check-release and block', () => {
  const blk = changes('RB stays in', BASE, (d) => E.setRole(d, 'RB', 'block'));
  assert.equal(O(blk, 'RB').role, 'block');
  assert.equal(O(blk, 'RB').route, null);
  assert.ok(!blk.offense.qb.progression.some((r) => r.targetId === 'RB'));
  const rt = changes('RB free releases', BASE, (d) => E.setRole(d, 'RB', 'route'));
  assert.equal(O(rt, 'RB').role, 'route');
  assert.equal(O(rt, 'RB').block, null);
  assert.equal(O(rt, 'RB').route.releaseDelay, 0, 'no check time left on a free release');
  const cr = changes('TE checks first', BASE, (d) => E.setRole(d, 'Y', 'check_release'));
  assert.equal(O(cr, 'Y').role, 'check_release');
  assert.ok(O(cr, 'Y').route.releaseDelay >= 0.9);
  assert.equal(O(cr, 'Y').route.name, 'seam', 'he keeps his route');
  changes('TE stays in', BASE, (d) => E.setRole(d, 'Y', 'block'));
  // a blocker sent back out gets a sensible default route and a place in the read order
  const out = changes('blocker released', blk, (d) => E.setRole(d, 'RB', 'route'));
  assert.equal(O(out, 'RB').route.name, 'flat');
  assert.ok(out.offense.qb.progression.some((r) => r.targetId === 'RB'));
  const chk = edit(blk, (d) => E.setRole(d, 'RB', 'check_release')).play;
  assert.equal(O(chk, 'RB').route.name, 'check_release');
  assert.equal(chk.offense.qb.progression[chk.offense.qb.progression.length - 1].targetId, 'RB');
  assert.deepEqual(validatePlay(chk), []);
  assert.equal(E.setRole(clonePlay(BASE), 'LT', 'route'), false);
  assert.equal(E.setRole(clonePlay(BASE), 'RB', 'check_release'), false, 'already his role');
  assert.equal(E.setRole(clonePlay(BASE), 'RB', 'spy'), false);
});

test('individual blocking assignment', () => {
  const p = changes('back takes the left end', BASE, (d) => E.setBlockTarget(d, 'RB', 'LE'));
  assert.deepEqual(O(p, 'RB').block, { rule: 'man', targetId: 'LE' });
  changes('tackle takes a tackle', BASE, (d) => E.setBlockTarget(d, 'LT', 'DT1'));
  const auto = edit(p, (d) => E.setBlockTarget(d, 'RB', 'auto')).play;
  assert.deepEqual(O(auto, 'RB').block, { rule: 'auto' });
  assert.equal(E.setBlockTarget(clonePlay(BASE), 'RB', 'NOBODY'), false);
  assert.equal(E.setBlockTarget(clonePlay(BASE), 'Z', 'LE'), false, 'a receiver running a route is not a protector');
  assert.equal(E.setBlockTarget(clonePlay(BASE), 'RB', null), false);
  assert.equal(E.isProtector(O(BASE, 'RB')), true);
  assert.equal(E.isProtector(O(BASE, 'QB')), false);
});

test('hot route: one hot receiver, thrown to when a free rusher comes', () => {
  // six rushers against five linemen once the back releases: somebody comes free
  const blitz = edit(playVs('cover0'), (d) => E.setRole(d, 'RB', 'route')).play;
  // (final pass, phase 4: the simulation-change claim is made with H. RB is already this play's check-down, which
  // the hot search falls back to anyway, so tagging HIM hot only changed a recording through a throw that an
  // engaged lineman's 95%-of-full reach used to abort; H is a receiver the tag really redirects the hot throw to.)
  // (phase 5, rating effects: 36 seeds and at least 3 changed recordings instead of 12 seeds and at least 1. The tag
  // redirects the hot throw on about one snap in eight here - 5 of the first 40 seeds before and after the
  // time-to-contact change, seeds 3 / 17 / 18 / 22 / 33 before, 17 / 18 / 22 / 30 / 33 after - and the only one of
  // those inside the first 12 moved out. Same claim, measured on three times the seeds with a higher minimum.)
  const HOT_SEEDS = Array.from({ length: 36 }, (_, i) => i + 1);
  changes('hot receiver', blitz, (d) => E.setHotReceiver(d, 'H'), { seeds: HOT_SEEDS, min: 3 });
  const hot = edit(blitz, (d) => E.setHotReceiver(d, 'RB')).play;
  assert.equal(E.hotReceiver(hot), 'RB');
  assert.equal(hot.offense.qb.progression.filter((r) => r.kind === 'hot').length, 1);
  const moved = edit(hot, (d) => E.setHotReceiver(d, 'H')).play;
  assert.equal(E.hotReceiver(moved), 'H');
  assert.equal(moved.offense.qb.progression.find((r) => r.targetId === 'RB').kind, 'read');
  const none = edit(moved, (d) => E.setHotReceiver(d, null)).play;
  assert.equal(E.hotReceiver(none), null);
  assert.deepEqual(validatePlay(none), []);
  assert.equal(E.setHotReceiver(clonePlay(BASE), 'LT'), false);
  assert.equal(E.setHotReceiver(clonePlay(BASE), null), false);
});

// ---------------------------------------------------------------------------------------------------------------
// 5. Quarterback progression
// ---------------------------------------------------------------------------------------------------------------

test('read order: reorder, tag, key defender, not-before time, remove and add', () => {
  const ids = (p) => p.offense.qb.progression.map((r) => r.targetId);
  assert.deepEqual(ids(BASE), ['Y', 'Z', 'H', 'X', 'RB']);
  const up = changes('H becomes the first read', BASE, (d) => E.moveRead(d, 2, 0));
  assert.deepEqual(ids(up), ['H', 'Y', 'Z', 'X', 'RB']);
  const dn = changes('X ahead of H', BASE, (d) => E.moveRead(d, 3, 2));
  assert.deepEqual(ids(dn), ['Y', 'Z', 'X', 'H', 'RB']);
  assert.deepEqual(ids(edit(BASE, (d) => E.moveRead(d, 0, 99)).play), ['Z', 'H', 'X', 'RB', 'Y'], 'clamped to the end');
  assert.equal(E.moveRead(clonePlay(BASE), 1, 1), false);
  assert.equal(E.moveRead(clonePlay(BASE), 9, 0), false);

  const al = changes('dig becomes an alert', BASE, (d) => E.setReadKind(d, 1, 'alert'));
  assert.equal(al.offense.qb.progression[1].kind, 'alert');
  changes('seam becomes a normal read', BASE, (d) => E.setReadKind(d, 0, 'read'));
  changes('shallow becomes a checkdown', BASE, (d) => E.setReadKind(d, 2, 'checkdown'));
  const hot = edit(edit(BASE, (d) => E.setReadKind(d, 2, 'hot')).play, (d) => E.setReadKind(d, 3, 'hot')).play;
  assert.deepEqual(hot.offense.qb.progression.map((r) => r.kind), ['alert', 'read', 'read', 'hot', 'checkdown'], 'only one hot read');
  assert.equal(E.setReadKind(clonePlay(BASE), 1, 'maybe'), false);

  // the key defender matters in the defender-key and high-low modes
  const dk = edit(BASE, (d) => E.setQbPlan(d, { progressionMode: 'defender_key' })).play;
  const nk = changes('no key defender', dk, (d) => E.setReadKey(d, 1, 'none'));
  assert.equal('keyDefender' in nk.offense.qb.progression[1], false);
  const mk = changes('key the Mike', dk, (d) => E.setReadKey(d, 1, 'MIKE'));
  assert.equal(mk.offense.qb.progression[1].keyDefender, 'MIKE');
  assert.equal(E.setReadKey(clonePlay(dk), 1, 'auto'), false);
  assert.equal(E.setReadKey(clonePlay(dk), 1, 'GHOST'), false);

  const mt = changes('not before 3 s', BASE, (d) => E.setReadMinTime(d, 1, 3));
  assert.equal(mt.offense.qb.progression[1].minTime, 3);
  assert.equal('minTime' in edit(mt, (d) => E.setReadMinTime(d, 1, 0)).play.offense.qb.progression[1], false);

  const rm = changes('take H out of the reads', BASE, (d) => E.removeRead(d, 2));
  assert.deepEqual(ids(rm), ['Y', 'Z', 'X', 'RB']);
  assert.deepEqual(E.unreadReceivers(rm), ['H']);
  const ad = changes('put H back', rm, (d) => E.addRead(d, 'H'));
  assert.deepEqual(ids(ad), ['Y', 'Z', 'X', 'H', 'RB'], 'ahead of the checkdown');
  assert.equal(E.addRead(clonePlay(ad), 'H'), false);
  assert.equal(E.addRead(clonePlay(BASE), 'LT'), false);
  assert.deepEqual(E.unreadReceivers(BASE), []);
});

test('quarterback plan: drop type, progression mode and decision style', () => {
  for (const id of E.DROP_IDS) {
    if (id === BASE.offense.qb.dropType) continue;
    const p = changes(`drop ${id}`, BASE, (d) => E.setQbPlan(d, { dropType: id }));
    assert.equal(p.offense.qb.dropType, id);
  }
  for (const id of ['high_low', 'defender_key', 'coverage']) changes(`mode ${id}`, BASE, (d) => E.setQbPlan(d, { progressionMode: id }));
  // half-field needs receivers to choose between on both sides
  changes('mode half_field', playVs('cover2', 'smash', 'gun_2x2'), (d) => E.setQbPlan(d, { progressionMode: 'half_field' }));
  changes('aggressiveness', BASE, (d) => E.setQbPlan(d, { aggressiveness: 1 }), { seeds: MANY_SEEDS });
  changes('risk tolerance', BASE, (d) => E.setQbPlan(d, { riskTolerance: 0 }));
  changes('separation wanted', BASE, (d) => E.setQbPlan(d, { minSeparation: 0 }));
  changes('anticipation', playVs('cover1'), (d) => E.setQbPlan(d, { anticipation: 1 }));
  const c = edit(BASE, (d) => E.setQbPlan(d, { minSeparation: 99, aggressiveness: -4 })).play;
  assert.equal(c.offense.qb.minSeparation, 5);
  assert.equal(c.offense.qb.aggressiveness, 0);
  assert.equal(E.setQbPlan(clonePlay(BASE), { dropType: 'shotput' }), false);
  assert.equal(E.setQbPlan(clonePlay(BASE), { progressionMode: 'vibes' }), false);
  assert.equal(E.setQbPlan(clonePlay(BASE), {}), false);
});

// ---------------------------------------------------------------------------------------------------------------
// Through the store: one undo step per action, and Run works on the edited play
// ---------------------------------------------------------------------------------------------------------------

test('store: editor actions are undoable updatePlay edits and the engine runs the result', () => {
  const store = createStore();
  const before = store.getState().play;
  store.dispatch(actions.updatePlay((d) => { E.applyPresetRoute(d, 'Z', 'post'); }));
  store.dispatch(actions.updatePlay((d) => { E.setMotion(d, 'H', 'jet'); }));
  store.dispatch(actions.updatePlay((d) => { E.setProtectionScheme(d, 'max'); }));
  store.dispatch(actions.updatePlay((d) => { E.moveRead(d, 2, 0); }));
  const s = store.getState();
  assert.equal(s.history.undo.length, 4);
  assert.ok(Object.isFrozen(s.play.offense.players[0]));
  assert.equal(s.play.offense.qb.progression[0].targetId, 'H');
  const out = store.dispatch(actions.runSim({ autoplay: false }));
  assert.ok(out && out.result, 'the engine ran the edited play');
  assert.equal(store.getState().sim.error, null);
  assert.ok(store.getState().sim.recording.meta.snapTick > 0, 'the motion delays the snap');
  for (let i = 0; i < 4; i++) store.dispatch(actions.undo());
  assert.equal(JSON.stringify(store.getState().play), JSON.stringify(before));
  // an edit that changes nothing adds no undo step
  store.dispatch(actions.updatePlay((d) => { E.setProtectionScheme(d, d.offense.protection.scheme); }));
  assert.equal(store.getState().history.undo.length, 0);
});

test('every library route still has a template (the picker never offers a dead id)', () => {
  for (const id of ROUTE_IDS) assert.ok(getRouteTemplate(id));
});
