import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignDefense, homeSides, DISGUISES, getDisguise, shownShell, shellSafeties, COVERAGE_SHELLS } from '../../src/defense/alignment.js';
import { buildRoster, unitOf } from '../../src/defense/personnel.js';
import { analyseOffense } from '../../src/defense/numbering.js';
import { getCoverage, COVERAGE_IDS } from '../../src/defense/coverages.js';
import { FIELD } from '../../src/core/constants.js';
import { FIXTURES, PACKAGE_IDS, poisoned } from './fixtures.js';

function setup(fx, pk, cov, opts) {
  const o = Object.assign({ ballY: FIELD.CENTER_Y, losX: 35, coverageId: cov, frontId: 'over' }, opts || {});
  const off = FIXTURES[fx]();
  const an = analyseOffense(off, { ballY: o.ballY });
  const roster = buildRoster(pk);
  const assignments = getCoverage(cov).assign(roster, an, o);
  const align = alignDefense(roster, off, Object.assign({ assignments }, o));
  return { off, an, roster, assignments, align };
}

test('corners align over the #1 receivers with the called cushion and leverage', () => {
  const base = setup('gunTripsRight', 'nickel', 'cover3', { cushion: 7, cornerLeverage: 'outside' });
  // X is #1 left at dy 18, Z is #1 right at dy -19
  assert.deepEqual(base.align.CB1, { dx: 7, dy: 19 });
  assert.deepEqual(base.align.CB2, { dx: 7, dy: -20 });
  const inside = setup('gunTripsRight', 'nickel', 'cover3', { cushion: 9, cornerLeverage: 'inside' });
  assert.deepEqual(inside.align.CB1, { dx: 9, dy: 17 });
  assert.deepEqual(inside.align.CB2, { dx: 9, dy: -18 });
  const head = setup('gunTripsRight', 'nickel', 'cover3', { cushion: 5, cornerLeverage: 'head' });
  assert.deepEqual(head.align.CB1, { dx: 5, dy: 18 });
});

test('press puts corners 1 yd off the ball', () => {
  const zone = setup('gunTripsRight', 'nickel', 'cover3', { pressLevel: 1 });
  assert.equal(zone.align.CB1.dx, 1);
  assert.equal(zone.align.CB2.dx, 1);
  const man = setup('gunTripsRight', 'nickel', 'cover1', { pressLevel: 0.6 });
  assert.equal(man.assignments.CB1.technique, 'press');
  assert.equal(man.align.CB1.dx, 1);
  assert.ok(Math.abs(man.align.CB1.dy - 18) <= 0.6);
  assert.equal(man.assignments.NB.technique, 'off'); // slots only press at >= 0.9
  const all = setup('gunTripsRight', 'nickel', 'cover1', { pressLevel: 1 });
  assert.equal(all.assignments.NB.technique, 'press');
  assert.ok(all.align.NB.dx <= 1.5);
  const blitz = setup('gunTripsRight', 'nickel', 'cover0_blitz', {});
  assert.equal(blitz.align.CB1.dx, 1);
  assert.equal(blitz.align.CB2.dx, 1);
});

test('nickel / apex defenders line up on #2 (and the hook-curl player on #3 versus trips)', () => {
  const c3 = setup('gunTripsRight', 'nickel', 'cover3');
  const h = c3.an.receivers.R[1];
  assert.equal(c3.assignments.NB.zone, 'curl_flat_R');
  assert.ok(Math.abs(c3.align.NB.dy - h.dy) <= 1.01, 'nickel over the slot');
  assert.equal(c3.align.NB.dx, 5);
  const base = setup('gun2x2', '43', 'cover2');
  // 4-3 versus a detached slot: the hook-curl backers walk out to the apex between #2 and the tackle
  const samSide = base.assignments.SAM.zone.slice(-1);
  const slot = base.an.receivers[samSide][1];
  const tackle = base.an.tackleDy[samSide];
  assert.ok(Math.abs(base.align.SAM.dy) > Math.abs(tackle) && Math.abs(base.align.SAM.dy) < Math.abs(slot.dy));
  assert.ok(base.align.SAM.dx >= 4 && base.align.SAM.dx <= 5);
  const empty = setup('emptyTrips', 'dime', 'cover2');
  const y = empty.an.receivers.R[2];
  assert.equal(empty.assignments.NB.zone, 'hook_curl_R');
  assert.ok(Math.abs(empty.align.NB.dy - y.dy) <= 1.01, 'hook-curl nickel walks out to #3');
});

test('off-ball linebackers are 4-5 yd deep and bump toward trips', () => {
  for (const pk of ['43', 'nickel', '34']) {
    for (const cov of ['cover2', 'cover3', 'cover4_drop', 'quarters_match', 'tampa2']) {
      const s = setup('iForm', pk, cov, { frontId: pk === '34' ? 'odd' : 'over' });
      for (const p of s.roster) {
        if (unitOf(p) !== 'LB' || s.assignments[p.id].type === 'rush') continue;
        if (s.align[p.id].dx <= 1.2) continue; // a 3-4 edge backer walked up on the line by the front
        if (s.assignments[p.id].zone === 'tampa_middle') { assert.equal(s.align[p.id].dx, 5.5); continue; }
        assert.ok(s.align[p.id].dx >= 4 && s.align[p.id].dx <= 5, `${pk}/${cov}/${p.id} depth ${s.align[p.id].dx}`);
      }
    }
  }
  const balanced = setup('gun2x2', 'nickel', 'cover2');
  const tripsR = setup('gunTripsRight', 'nickel', 'cover2');
  const tripsL = setup('gunTripsLeft', 'nickel', 'cover2');
  assert.equal(balanced.align.MIKE.dy, 0);
  assert.ok(tripsR.align.MIKE.dy <= -1, 'MIKE bumps to trips right');
  assert.ok(tripsL.align.MIKE.dy >= 1, 'MIKE bumps to trips left');
});

test('safety shells: two-high on the hashes, single-high in the middle, depth follows safetyDepth', () => {
  const c2 = setup('gun2x2', 'nickel', 'cover2', { safetyDepth: 13 });
  assert.equal(c2.align.FS.dx, 13);
  assert.equal(c2.align.SS.dx, 13);
  const ys = [c2.align.FS.dy, c2.align.SS.dy].sort((a, b) => a - b);
  assert.ok(Math.abs(ys[0] - (FIELD.HASH_R - 2 - FIELD.CENTER_Y)) < 0.02);
  assert.ok(Math.abs(ys[1] - (FIELD.HASH_L + 2 - FIELD.CENTER_Y)) < 0.02);
  const c3 = setup('gun2x2', 'nickel', 'cover3', { safetyDepth: 14 });
  assert.equal(c3.align.FS.dx, 15);
  assert.ok(Math.abs(c3.align.FS.dy) <= 1.5, 'post safety in the middle of the field');
  assert.ok(c3.align.SS.dx <= 8, 'the down safety shows the rotation');
  const q = setup('gun2x2', 'nickel', 'quarters_match', { safetyDepth: 12 });
  assert.equal(q.align.FS.dx, 10);
  assert.equal(q.align.SS.dx, 10);
  // ball on the left hash: the middle safety splits the difference toward the wide field
  const hash = setup('gun2x2', 'nickel', 'cover3', { ballY: FIELD.HASH_L });
  assert.ok(hash.align.FS.dy < 0);
});

test('every defender is in bounds and onside for every coverage, package, formation and ball spot', () => {
  const spots = [
    { ballY: FIELD.CENTER_Y, losX: 35 }, { ballY: FIELD.HASH_L, losX: 60 }, { ballY: FIELD.HASH_R, losX: 20 },
    { ballY: FIELD.HASH_L, losX: 108 }, { ballY: FIELD.HASH_R, losX: 10.5 },
  ];
  let checked = 0;
  for (const fx of Object.keys(FIXTURES)) {
    for (const pk of PACKAGE_IDS) {
      for (const cov of COVERAGE_IDS) {
        for (const sp of spots) {
          for (const disguiseId of [null, 'cover2_shell', 'cover0_shell']) {
            const s = setup(fx, pk, cov, Object.assign({ disguiseId, frontId: undefined }, sp));
            assert.equal(Object.keys(s.align).length, 11);
            for (const p of s.roster) {
              const a = s.align[p.id];
              const tag = `${fx}/${pk}/${cov}/${sp.ballY.toFixed(1)}/${sp.losX}/${disguiseId}/${p.id} (${a.dx}, ${a.dy})`;
              assert.ok(Number.isFinite(a.dx) && Number.isFinite(a.dy), tag);
              const x = sp.losX + a.dx;
              const y = sp.ballY + a.dy;
              assert.ok(a.dx >= 0.75, tag + ' onside');
              assert.ok(x < FIELD.LENGTH, tag + ' in front of the end line');
              assert.ok(y >= 1.49 && y <= FIELD.WIDTH - 1.49, tag + ' inside the sidelines');
              checked++;
            }
          }
        }
      }
    }
  }
  assert.ok(checked > 50000);
});

test('no two defenders share a spot (base looks at midfield)', () => {
  for (const fx of Object.keys(FIXTURES)) {
    for (const pk of PACKAGE_IDS) {
      for (const cov of COVERAGE_IDS) {
        const s = setup(fx, pk, cov, { frontId: undefined });
        for (let i = 0; i < 11; i++) {
          for (let j = i + 1; j < 11; j++) {
            const a = s.align[s.roster[i].id];
            const b = s.align[s.roster[j].id];
            assert.ok(Math.hypot(a.dx - b.dx, a.dy - b.dy) >= 0.85, `${fx}/${pk}/${cov}: ${s.roster[i].id} on ${s.roster[j].id}`);
          }
        }
      }
    }
  }
});

test('near the goal line deep players compress instead of leaving the field', () => {
  const s = setup('gunTripsRight', 'nickel', 'cover3', { losX: 106, safetyDepth: 14 });
  assert.ok(106 + s.align.FS.dx <= 119.25);
  assert.ok(s.align.FS.dx > s.align.MIKE.dx);
});

test('disguise: the shown shell changes alignment, never assignments', () => {
  const real = setup('gunTripsRight', 'nickel', 'cover3');
  const shown = setup('gunTripsRight', 'nickel', 'cover3', { disguiseId: 'cover2_shell', safetyDepth: 12 });
  assert.deepEqual(shown.assignments, real.assignments);
  // two-high picture: both safeties deep, outside the hashes, on opposite sides of the ball
  assert.equal(shown.align.FS.dx, 12);
  assert.equal(shown.align.SS.dx, 12);
  assert.ok(shown.align.FS.dy * shown.align.SS.dy < 0);
  assert.ok(Math.abs(Math.abs(shown.align.FS.dy) - 5.08) < 0.05 && Math.abs(Math.abs(shown.align.SS.dy) - 5.08) < 0.05);
  assert.ok(real.align.SS.dx <= 8, 'without the disguise the strong safety is already down');
  for (const p of real.roster) {
    if (p.id === 'FS' || p.id === 'SS') continue;
    assert.deepEqual(shown.align[p.id], real.align[p.id], p.id + ' is not part of the shell');
  }
  // single-high show over a real Cover 2 / Quarters
  for (const cov of ['cover2', 'quarters_match']) {
    const r2 = setup('gun2x2', 'nickel', cov);
    const s2 = setup('gun2x2', 'nickel', cov, { disguiseId: 'cover1_shell' });
    assert.deepEqual(s2.assignments, r2.assignments);
    assert.ok(s2.align.FS.dx >= 12 && Math.abs(s2.align.FS.dy) <= 1.5, 'FS shows the post');
    assert.ok(s2.align.SS.dx <= 8, 'SS shows down');
    assert.ok(r2.align.SS.dx >= 10);
  }
  // zero show: both safeties down, corners pressed
  const z = setup('gun2x2', 'nickel', 'cover4_drop', { disguiseId: 'cover0_shell' });
  assert.ok(z.align.FS.dx <= 7 && z.align.SS.dx <= 7);
  assert.equal(z.align.CB1.dx, 1);
  assert.equal(z.align.CB2.dx, 1);
  // corner-only disguises
  const off = setup('gun2x2', 'nickel', 'cover1', { pressLevel: 1, disguiseId: 'off_show' });
  assert.ok(off.align.CB1.dx >= 8);
  assert.equal(off.assignments.CB1.technique, 'press');
  const pr = setup('gun2x2', 'nickel', 'cover3', { disguiseId: 'press_show' });
  assert.equal(pr.align.CB1.dx, 1);
  assert.equal(pr.align.FS.dx, setup('gun2x2', 'nickel', 'cover3').align.FS.dx);
});

test('disguise registry and shown shell', () => {
  assert.ok(DISGUISES.length >= 6);
  for (const d of DISGUISES) assert.ok(d.id && d.label && d.doc.length > 10);
  assert.equal(getDisguise(null), null);
  assert.equal(getDisguise('none'), null);
  assert.equal(getDisguise('bogus'), null);
  assert.equal(getDisguise('two_high').id, 'cover2_shell');
  assert.equal(shownShell('cover3', null), '1-high');
  assert.equal(shownShell('cover3', 'cover2_shell'), '2-high');
  assert.equal(shownShell('cover2', 'cover1_shell'), '1-high');
  assert.equal(shownShell('cover2', 'press_show'), '2-high');
  assert.equal(shownShell('quarters_match', 'cover0_shell'), '0');
  for (const id of COVERAGE_IDS) assert.ok(['0', '1-high', '2-high'].includes(COVERAGE_SHELLS[id]), id);
  assert.deepEqual(shellSafeties(buildRoster('nickel')).map((p) => p.id), ['FS', 'SS']);
  assert.equal(shellSafeties(buildRoster({ dl: 4, lb: 5, db: 2 })).length, 0);
});

test('home sides follow the formation', () => {
  const r = buildRoster('43');
  const right = homeSides(r, analyseOffense(FIXTURES.gunTripsRight()));
  const left = homeSides(r, analyseOffense(FIXTURES.gunTripsLeft()));
  assert.equal(right.SS, 'R');
  assert.equal(right.FS, 'L');
  assert.equal(right.SAM, 'R');
  assert.equal(right.WILL, 'L');
  assert.equal(left.SS, 'L');
  assert.equal(left.SAM, 'L');
  assert.equal(right.CB1, 'L');
  assert.equal(left.CB1, 'L'); // corners keep their sides
  assert.equal(right.CB2, 'R');
  assert.equal(right.LE, 'R');
  assert.equal(homeSides(buildRoster('nickel'), analyseOffense(FIXTURES.gunTripsRight())).NB, 'R');
  assert.equal(homeSides(buildRoster('nickel'), analyseOffense(FIXTURES.gunTripsLeft())).NB, 'L');
});

test('alignment works without assignments and never reads routes', () => {
  const roster = buildRoster('nickel');
  const align = alignDefense(roster, poisoned(FIXTURES.gunTripsRight()), { coverageId: 'cover2', ballY: FIELD.HASH_R, losX: 40 });
  assert.equal(Object.keys(align).length, 11);
  assert.ok(align.FS.dx >= 10 && align.SS.dx >= 10);
  assert.ok(align.CB1.dy > 10 && align.CB2.dy < -10);
  assert.ok(align.LE.dx < 1.5);
  const one = alignDefense(roster, FIXTURES.gunTripsRight(), { coverageId: 'cover3' });
  assert.ok(one.FS.dx >= 12);
  assert.ok(one.SS.dx <= 8);
  assert.equal(Object.keys(alignDefense(roster, [], {})).length, 11);
});
