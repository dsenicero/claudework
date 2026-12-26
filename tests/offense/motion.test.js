import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import { buildAlignment } from '../../src/offense/formations.js';
import {
  MOTION_TYPES, MOTION_IDS, MOTION_RULES, getMotionType, buildMotion, applyMotion, motionEndAlign, motionLength, motionDuration,
  motionSnapDirection, checkMotion, mirrorMotion,
} from '../../src/offense/motion.js';

const pl = () => buildAlignment('gun_trips_r', '11');
const get = (players, id) => players.find((p) => p.id === id);

test('motion catalogue', () => {
  assert.deepEqual(MOTION_IDS, ['jet', 'orbit', 'return', 'shift', 'across']);
  for (const m of MOTION_TYPES) assert.ok(m.label && m.doc && typeof m.snapOnMotion === 'boolean');
  assert.ok(MOTION_RULES.length >= 3);
  assert.equal(getMotionType('zip'), null);
  assert.throws(() => buildMotion(get(pl(), 'H'), 'zip'));
});

test('every motion type builds a legal ball-frame path for receivers on either side and either hash', () => {
  for (const f of ['gun_trips_r', 'gun_trips_l']) {
    for (const ballY of [FIELD.HASH_R, FIELD.CENTER_Y, FIELD.HASH_L]) {
      const players = buildAlignment(f, '11', { ballY });
      for (const id of ['H', 'Y']) {
        for (const type of MOTION_IDS) {
          const moved = applyMotion(players, id, type, { ballY });
          const p = get(moved, id);
          assert.equal(p.motion.type, type);
          assert.ok(p.motion.points.length >= 1);
          for (const q of p.motion.points) {
            assert.ok(q.dx <= -1, `${type} stays behind the line`);
            const y = ballY + q.dy;
            assert.ok(y > 2 && y < FIELD.WIDTH - 2, `${type} in bounds`);
          }
          assert.deepEqual(checkMotion(moved, { ballY }), [], `${f} ${id} ${type}`);
          assert.ok(motionLength(p) > 1);
          assert.ok(motionDuration(p) > 0.2);
          assert.ok(motionSnapDirection(p).dx <= 0.17);
          assert.equal(get(players, id).motion, null, 'input untouched');
        }
      }
    }
  }
});

test('shape of each motion', () => {
  const h = get(pl(), 'H'); // right slot, dy = -11.5
  const jet = buildMotion(h, 'jet');
  assert.equal(jet.snapOnMotion, true);
  const je = jet.points[jet.points.length - 1];
  assert.ok(je.dy < 0 && je.dy > -4.5, 'snapped as he reaches the tackle box, same side');
  assert.equal(jet.points[0].dx, je.dx, 'flat track');
  const orbit = buildMotion(h, 'orbit', { qbDx: -5 });
  assert.ok(orbit.points[orbit.points.length - 1].dx < -5, 'behind the quarterback');
  const ret = buildMotion(h, 'return');
  assert.ok(Math.abs(ret.points[0].dy) < Math.abs(ret.points[1].dy), 'goes in, then back out');
  assert.ok(Math.abs(ret.points[1].dy) <= 11.5);
  const shift = buildMotion(h, 'shift');
  assert.equal(shift.snapOnMotion, false);
  assert.equal(shift.points.length, 1);
  assert.deepEqual(buildMotion(h, 'shift', { to: { dx: -1.5, dy: -4 } }).points, [{ dx: -1.5, dy: -4 }]);
  const across = buildMotion(h, 'across');
  assert.equal(across.snapOnMotion, false);
  assert.ok(across.points[across.points.length - 1].dy > 5, 'ends on the other side');
  assert.equal(buildMotion(h, 'across', { snapOnMotion: true }).snapOnMotion, true);
});

test('motionEndAlign, clearing motion, mirror', () => {
  const moved = applyMotion(pl(), 'H', 'across');
  const h = get(moved, 'H');
  assert.deepEqual(motionEndAlign(h), h.motion.points[h.motion.points.length - 1]);
  assert.deepEqual(motionEndAlign(get(pl(), 'H')), get(pl(), 'H').align);
  assert.equal(get(applyMotion(moved, 'H', null), 'H').motion, null);
  assert.equal(get(applyMotion(moved, 'H', 'none'), 'H').motion, null);
  const m = mirrorMotion(h.motion);
  assert.deepEqual(mirrorMotion(m), h.motion);
  assert.equal(m.points[0].dy, -h.motion.points[0].dy);
  assert.equal(motionLength(get(pl(), 'H')), 0);
  assert.equal(motionDuration(get(pl(), 'H')), 0);
  assert.deepEqual(motionSnapDirection(h), { dx: 0, dy: 0 });
  assert.ok(motionDuration(h) > motionLength(h) / 6, 'a shift adds the one-second set');
});

test('checkMotion catches each rule', () => {
  const players = pl();
  const codes = (list) => checkMotion(list).map((v) => v.code);
  assert.deepEqual(codes(players), []);
  assert.ok(codes(applyMotion(applyMotion(players, 'H', 'jet'), 'RB', 'orbit')).includes('motion_multiple'));
  // two shifts are fine (both reset before the snap)
  assert.deepEqual(codes(applyMotion(applyMotion(players, 'H', 'shift'), 'Y', 'shift', { to: { dx: -1.5, dy: -8 } })), []);
  const fwd = players.map((p) => (p.id === 'RB' ? { ...p, motion: { type: 'jet', points: [{ dx: -2, dy: 3 }], snapOnMotion: true } } : p));
  assert.ok(codes(fwd).includes('motion_forward'));
  assert.ok(codes(applyMotion(players, 'X', 'jet')).includes('motion_on_line'));
  assert.ok(codes(applyMotion(players, 'C', 'shift')).includes('motion_ineligible'));
  const empty = players.map((p) => (p.id === 'H' ? { ...p, motion: { type: 'jet', points: [], snapOnMotion: true } } : p));
  assert.ok(codes(empty).includes('motion_bad_path'));
  const oob = players.map((p) => (p.id === 'H' ? { ...p, motion: { type: 'shift', points: [{ dx: -1.5, dy: -40 }], snapOnMotion: false } } : p));
  assert.ok(codes(oob).includes('motion_bad_path'));
  const uc = buildAlignment('singleback', '11').map((p) => (p.id === 'QB' ? { ...p, motion: { type: 'shift', points: [{ dx: -1.2, dy: 2 }], snapOnMotion: false } } : p));
  assert.ok(checkMotion(uc).some((v) => v.code === 'motion_ineligible' && v.playerIds[0] === 'QB'));
});
