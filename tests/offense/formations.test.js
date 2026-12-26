import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import { PERSONNEL_IDS } from '../../src/offense/personnel.js';
import {
  FORMATIONS, FORMATION_IDS, getFormation, listFormations, buildAlignment, mirrorFormation, adaptSplit, snapToGrid, snapPlayersToGrid,
  autoSpace, separateOverlaps, clampAlignmentToField, receiverNumbering, supportedPersonnel, formationSupports, assignSpots,
  GUARD_SPLIT, TACKLE_SPLIT, MIN_SIDELINE_MARGIN,
} from '../../src/offense/formations.js';
import { checkFormation } from '../../src/offense/legality.js';
import { buildOffense } from '../../src/offense/offenseBuilder.js';

const SPOTS = [['L', FIELD.HASH_L], ['M', FIELD.CENTER_Y], ['R', FIELD.HASH_R]];

test('library contains every formation the owner listed', () => {
  const need = ['gun_2x2', 'gun_trips_r', 'gun_trips_l', 'gun_bunch_r', 'gun_tight', 'gun_empty', 'gun_spread', 'gun_y_off', 'pistol', 'singleback',
    'i_form', 'strong_i', 'weak_i', 'five_wide', 'unbalanced_r', 'gun_trey_r', 'singleback_ace', 'gun_split'];
  for (const id of need) assert.ok(getFormation(id), id);
  assert.equal(new Set(FORMATION_IDS).size, FORMATION_IDS.length);
  for (const f of FORMATIONS) {
    assert.ok(f.name && f.doc && f.personnel.length > 0, f.id);
    assert.ok(['gun', 'pistol', 'under'].includes(f.family));
  }
});

test('every personnel grouping has at least two formations; listFormations filters', () => {
  for (const p of PERSONNEL_IDS) {
    const l = listFormations(p);
    assert.ok(l.length >= 2, `${p}: ${l.length}`);
    for (const f of l) assert.ok(f.personnel.includes(p));
  }
  assert.equal(listFormations().length, FORMATIONS.length);
  assert.ok(!formationSupports('i_form', '10'));
  assert.ok(formationSupports('i_form', '21'));
  assert.deepEqual(supportedPersonnel('gun_split'), ['20', '21', '22']);
  assert.equal(assignSpots('nope', '11'), null);
  assert.throws(() => buildAlignment('nope', '11'));
  assert.throws(() => buildAlignment('i_form', '00'));
});

test('every formation x supported personnel builds 11 legal, in-bounds players on both hashes and the middle', () => {
  let n = 0;
  for (const f of FORMATIONS) {
    for (const pers of f.personnel) {
      for (const [spot, ballY] of SPOTS) {
        const pl = buildAlignment(f.id, pers, { ballY: spot });
        const tag = `${f.id} ${pers} ${spot}`;
        assert.equal(pl.length, 11, tag);
        assert.equal(new Set(pl.map((p) => p.id)).size, 11, tag);
        const res = checkFormation(pl, { ballY });
        assert.deepEqual(res.violations, [], tag);
        assert.equal(res.legal, true, tag);
        assert.equal(res.onLineCount, 7, tag);
        for (const p of pl) {
          const y = ballY + p.align.dy;
          assert.ok(y >= MIN_SIDELINE_MARGIN - 1e-9 && y <= FIELD.WIDTH - MIN_SIDELINE_MARGIN + 1e-9, `${tag} ${p.id} y=${y}`);
          assert.ok(p.align.dx < 0, `${tag} ${p.id}`);
          assert.ok(p.attrs && p.body && typeof p.num === 'number' && p.name, tag);
        }
        // nobody closer than a yard to anyone else
        for (let i = 0; i < 11; i++) for (let j = i + 1; j < 11; j++) {
          const d = Math.hypot(pl[i].align.dx - pl[j].align.dx, pl[i].align.dy - pl[j].align.dy);
          const underCentre = pl[i].id === 'QB' && pl[j].id === 'C' && f.family === 'under';
          assert.ok(d >= (underCentre ? 0.6 : 1), `${tag} ${pl[i].id}/${pl[j].id} ${d}`);
        }
        n++;
      }
    }
  }
  assert.ok(n > 300);
});

test('line splits, QB depth by family, default demo alignment', () => {
  const pl = buildAlignment('gun_trips_r', '11', { ballY: 'M' });
  const by = Object.fromEntries(pl.map((p) => [p.id, p]));
  assert.equal(by.C.align.dy, 0);
  assert.equal(by.LG.align.dy, GUARD_SPLIT);
  assert.equal(by.RT.align.dy, -TACKLE_SPLIT);
  assert.ok(GUARD_SPLIT >= 1.0 && GUARD_SPLIT <= 1.2 && TACKLE_SPLIT - GUARD_SPLIT >= 1.0 && TACKLE_SPLIT - GUARD_SPLIT <= 1.2);
  assert.equal(by.QB.align.dx, -5);
  assert.ok(by.X.align.dy > 10 && by.X.onLine);
  for (const id of ['Z', 'H', 'Y']) assert.ok(by[id].align.dy < -4, id);
  assert.ok(by.Z.onLine && !by.H.onLine && !by.Y.onLine);
  assert.ok(by.Z.align.dy < by.H.align.dy && by.H.align.dy < by.Y.align.dy);
  assert.ok(by.H.align.dx <= -1 && by.Y.align.dx <= -1);
  assert.equal(buildAlignment('pistol', '11').find((p) => p.id === 'QB').align.dx, -4);
  assert.ok(buildAlignment('i_form', '21').find((p) => p.id === 'QB').align.dx > -2);
  const i = Object.fromEntries(buildAlignment('i_form', '21').map((p) => [p.id, p]));
  assert.ok(i.FB.align.dx > i.RB.align.dx && i.FB.align.dy === 0 && i.RB.align.dy === 0);
  const si = Object.fromEntries(buildAlignment('strong_i', '21').map((p) => [p.id, p]));
  const wi = Object.fromEntries(buildAlignment('weak_i', '21').map((p) => [p.id, p]));
  assert.ok(Math.sign(si.FB.align.dy) === Math.sign(si.Y.align.dy));
  assert.ok(Math.sign(wi.FB.align.dy) === -Math.sign(wi.Y.align.dy));
  // unbalanced: four linemen on one side of the centre... LT lines up outside RT
  const u = Object.fromEntries(buildAlignment('unbalanced_r', '11').map((p) => [p.id, p]));
  assert.ok(u.LT.align.dy < u.RT.align.dy && u.Y.onLine && u.Y.align.dy > u.LG.align.dy);
  // empty sets have nobody in the backfield but the QB
  for (const id of ['gun_empty', 'five_wide']) {
    const e = buildAlignment(id, '11');
    assert.equal(receiverNumbering(e).backs.length, 0, id);
  }
});

test('hash adaptation: boundary splits compress, field splits widen, core untouched, bunch stays rigid', () => {
  assert.equal(adaptSplit(17, 'M'), 17);
  assert.equal(adaptSplit(-3.4, 'L'), -3.4);
  const boundary = adaptSplit(17, 'L');
  const field = adaptSplit(-17, 'L');
  assert.ok(boundary < 17 && boundary > 12);
  assert.ok(field < -17 && field > -22);
  assert.ok(Math.abs(adaptSplit(17, 'L') + adaptSplit(-17, 'R')) < 1e-3);
  assert.ok(Math.abs(adaptSplit(30, 'M')) <= FIELD.HALF_WIDTH - MIN_SIDELINE_MARGIN + 1e-9);
  const mid = Object.fromEntries(buildAlignment('gun_bunch_r', '11', { ballY: 'M' }).map((p) => [p.id, p.align.dy]));
  const hash = Object.fromEntries(buildAlignment('gun_bunch_r', '11', { ballY: 'R' }).map((p) => [p.id, p.align.dy]));
  assert.ok(Math.abs((mid.Z - mid.Y) - (hash.Z - hash.Y)) < 0.011);
  assert.ok(Math.abs((mid.H - mid.Y) - (hash.H - hash.Y)) < 0.011);
  assert.ok(Math.abs(hash.Y) < Math.abs(mid.Y));
});

test('roster reuse keeps attributes, numbers and names', () => {
  const a = buildAlignment('gun_2x2', '11');
  a.find((p) => p.id === 'X').attrs.spd = 3;
  a.find((p) => p.id === 'X').name = 'Custom Name';
  const b = buildAlignment('gun_trips_l', '11', { roster: a });
  assert.equal(b.find((p) => p.id === 'X').attrs.spd, 3);
  assert.equal(b.find((p) => p.id === 'X').name, 'Custom Name');
  assert.notEqual(b.find((p) => p.id === 'X').attrs, a.find((p) => p.id === 'X').attrs);
});

test('mirrorFormation is an involution and keeps LT on the left', () => {
  for (const f of FORMATIONS) {
    const pers = f.personnel[0];
    const o = buildOffense({ formationId: f.id, personnel: pers, conceptId: 'dagger', motion: f.family === 'gun' && pers !== '00' ? { playerId: 'X', type: 'shift' } : null });
    const m = mirrorFormation(o.players);
    const mm = mirrorFormation(m);
    assert.deepEqual(mm, o.players, f.id);
    assert.equal(checkFormation(mirrorFormation(buildAlignment(f.id, pers))).legal, true, f.id);
    const by = Object.fromEntries(m.map((p) => [p.id, p]));
    const orig = Object.fromEntries(o.players.map((p) => [p.id, p]));
    assert.equal(by.LG.align.dy > 0, true);
    assert.equal(by.RG.align.dy < 0, true);
    for (const p of o.players) {
      if (p.pos === 'OL') continue;
      assert.equal(by[p.id].align.dy, p.align.dy === 0 ? 0 : -p.align.dy);
      if (p.route) for (let i = 0; i < p.route.points.length; i++) assert.equal(by[p.id].route.points[i].dy + orig[p.id].route.points[i].dy, 0);
    }
    assert.notEqual(m[0], o.players[0]);
  }
  // mirrored twins equal mirroring the base formation
  const twin = buildAlignment('gun_trips_l', '11').map((p) => [p.id, p.align.dx, p.align.dy, p.onLine]);
  const flipped = mirrorFormation(buildAlignment('gun_trips_r', '11')).map((p) => [p.id, p.align.dx, p.align.dy, p.onLine]);
  assert.deepEqual(twin, flipped);
  const ub = Object.fromEntries(mirrorFormation(buildAlignment('unbalanced_r', '11')).map((p) => [p.id, p.align.dy]));
  assert.deepEqual(ub, Object.fromEntries(buildAlignment('unbalanced_l', '11').map((p) => [p.id, p.align.dy])));
});

test('snapToGrid and spacing helpers', () => {
  assert.equal(snapToGrid(3.26), 3.5);
  assert.equal(snapToGrid(-3.24), -3);
  assert.equal(snapToGrid(3.26, 1), 3);
  assert.equal(snapToGrid(0.1, 0.25), 0);
  assert.ok(Object.is(snapToGrid(-0.1), 0));
  assert.deepEqual(snapToGrid({ dx: -1.4, dy: 8.8 }), { dx: -1.5, dy: 9 });
  const pl = buildAlignment('gun_trips_r', '11');
  const snapped = snapPlayersToGrid(pl.map((p) => (p.id === 'H' ? { ...p, align: { dx: -1.37, dy: -11.31 } } : p)));
  assert.deepEqual(snapped.find((p) => p.id === 'H').align, { dx: -1.5, dy: -11.5 });
  assert.equal(snapped.find((p) => p.id === 'LT').align.dx, -0.7);

  const spaced = autoSpace(pl, { inner: 6 });
  const r = ['Z', 'H', 'Y'].map((id) => spaced.find((p) => p.id === id).align.dy);
  assert.deepEqual(r, [-18, -12, -6]);
  assert.equal(spaced.find((p) => p.id === 'X').align.dy, 17);
  assert.equal(pl.find((p) => p.id === 'H').align.dy, -11.5, 'input untouched');

  const stacked = pl.map((p) => (p.id === 'H' ? { ...p, align: { dx: -1.5, dy: -6.2 } } : p));
  const sep = separateOverlaps(stacked, 1.5);
  assert.ok(Math.abs(sep.find((p) => p.id === 'H').align.dy - sep.find((p) => p.id === 'Y').align.dy) >= 1.5 - 1e-9);

  const wide = pl.map((p) => (p.id === 'X' ? { ...p, align: { dx: 0.5, dy: 40 } } : p));
  const cl = clampAlignmentToField(wide, 'M');
  const x = cl.find((p) => p.id === 'X');
  assert.ok(FIELD.CENTER_Y + x.align.dy <= FIELD.WIDTH - MIN_SIDELINE_MARGIN + 0.01 && x.align.dx < 0);
  assert.equal(checkFormation(cl).legal, true);
});

test('receiverNumbering counts outside-in per side and finds strength', () => {
  const t = receiverNumbering(buildAlignment('gun_trips_r', '11'));
  assert.deepEqual(t.R, ['Z', 'H', 'Y']);
  assert.deepEqual(t.L, ['X']);
  assert.deepEqual(t.backs, ['RB']);
  assert.equal(t.strong, 'R');
  assert.equal(t.shape, '3x1');
  assert.deepEqual(t.roles, { S1: 'Z', S2: 'H', S3: 'Y', W1: 'X', RB: 'RB' });
  assert.deepEqual(t.byId.H, { side: 'R', number: 2, role: 'S2', group: 'strong' });
  assert.equal(t.byId.RB.group, 'back');
  const l = receiverNumbering(buildAlignment('gun_trips_l', '11'));
  assert.equal(l.strong, 'L');
  assert.deepEqual(l.L, ['Z', 'H', 'Y']);
  // 2x2: tie broken by the tight end, then by the wide side of the field
  const d = receiverNumbering(buildAlignment('gun_2x2', '11'));
  assert.equal(d.strong, 'R');
  assert.equal(d.shape, '2x2');
  const s10 = buildAlignment('gun_2x2', '10', { ballY: 'R' });
  assert.equal(receiverNumbering(s10, { ballY: FIELD.HASH_R }).strong, 'L');
  assert.equal(receiverNumbering(s10, { ballY: FIELD.HASH_L }).strong, 'R');
  assert.equal(receiverNumbering(s10, { strength: 'L' }).strong, 'L');
  const i = receiverNumbering(buildAlignment('i_form', '21'));
  assert.deepEqual(i.backs, ['RB', 'FB']);
  assert.equal(i.roles.RB, 'RB');
  assert.equal(i.roles.B2, 'FB');
  assert.equal(i.byId.RB.side, null);
  const only = receiverNumbering(buildAlignment('gun_trips_r', '11'), { only: ['Z', 'Y', 'X'] });
  assert.deepEqual(only.R, ['Z', 'Y']);
});
