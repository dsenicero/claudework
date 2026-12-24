import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyseOffense, receiverNumber, findEligible, manTargets } from '../../src/defense/numbering.js';
import { FIELD } from '../../src/core/constants.js';
import { FIXTURES, poisoned } from './fixtures.js';

const ids = (list) => list.map((r) => r.id);

test('trips right: receivers numbered outside-in on each side', () => {
  const an = analyseOffense(FIXTURES.gunTripsRight());
  assert.deepEqual(ids(an.receivers.R), ['Z', 'H', 'Y']);
  assert.deepEqual(an.receivers.R.map((r) => r.number), [1, 2, 3]);
  assert.deepEqual(ids(an.receivers.L), ['X']);
  assert.equal(an.passStrength, 'R');
  assert.equal(an.weakSide, 'L');
  assert.equal(an.structure, '3x1');
  assert.equal(an.family, '3x1');
  assert.equal(an.isTrips, true);
  assert.equal(an.tripsSide, 'R');
  assert.equal(an.teSide, 'R');
  assert.equal(an.te.R.id, 'Y');
  assert.equal(an.runStrength, 'R');
  assert.equal(an.isEmpty, false);
  assert.deepEqual(ids(an.backs), ['RB']);
  assert.equal(an.backs[0].side, 'L');
  assert.equal(an.backs[0].number, 2); // the back is the final #2 to the single-receiver side
  assert.equal(an.backfield.qbSet, 'gun');
  assert.equal(an.backfield.set, 'offset_L');
  assert.equal(an.qb.id, 'QB');
  assert.equal(an.eligibles.length, 5);
  assert.equal(receiverNumber(an, 'R', 2).id, 'H');
  assert.equal(receiverNumber(an, 'L', 2), null);
  assert.equal(findEligible(an, 'RB').isBack, true);
  assert.equal(findEligible(an, 'LT'), null);
  assert.equal(an.receivers.R[0].kind, 'wide');
  assert.equal(an.receivers.R[1].kind, 'slot');
  assert.equal(an.receivers.R[2].kind, 'te');
  assert.match(an.label, /Trips R/);
});

test('mirrored trips flips every side-dependent answer', () => {
  const an = analyseOffense(FIXTURES.gunTripsLeft());
  assert.deepEqual(ids(an.receivers.L), ['Z', 'H', 'Y']);
  assert.equal(an.passStrength, 'L');
  assert.equal(an.tripsSide, 'L');
  assert.equal(an.teSide, 'L');
  assert.equal(an.backs[0].side, 'R');
});

test('bunch detection and numbering inside the bunch', () => {
  const an = analyseOffense(FIXTURES.bunchRight());
  assert.equal(an.bunch.R, true);
  assert.equal(an.bunch.L, false);
  assert.equal(an.family, 'bunch');
  assert.deepEqual(ids(an.receivers.R), ['Z', 'Y', 'H']); // widest first
  assert.equal(an.compressed.L, false);
  assert.equal(analyseOffense(FIXTURES.gunTripsRight()).bunch.R, false);
});

test('empty: no backs, a back split wide is numbered as a receiver', () => {
  const an = analyseOffense(FIXTURES.emptyTrips());
  assert.equal(an.isEmpty, true);
  assert.equal(an.family, 'empty');
  assert.equal(an.structure, '3x2');
  assert.equal(an.backs.length, 0);
  assert.deepEqual(ids(an.receivers.L), ['X', 'RB']);
  assert.equal(findEligible(an, 'RB').number, 2);
  assert.equal(findEligible(an, 'RB').isBack, false);
  assert.equal(an.backfield.set, 'empty');
  assert.equal(an.eligibles.length, 5);
});

test('I-formation, under center, pistol and stack', () => {
  const i = analyseOffense(FIXTURES.iForm());
  assert.equal(i.backfield.qbSet, 'under');
  assert.equal(i.backfield.set, 'i');
  assert.equal(i.backs.length, 2);
  assert.equal(i.backs[0].id, 'FB'); // nearest the line first
  assert.equal(i.structure, '2x1');
  assert.equal(i.passStrength, 'R');
  const p = analyseOffense(FIXTURES.pistolStack());
  assert.equal(p.backfield.qbSet, 'pistol');
  assert.equal(p.backfield.set, 'dot');
  assert.equal(p.stack.L, true);
  assert.equal(p.stack.R, false);
  assert.deepEqual(ids(p.receivers.L), ['H', 'X']);
});

test('balanced 2x2: strength goes to the wide side of the field when the ball is on a hash', () => {
  const off = FIXTURES.gun2x2();
  const mid = analyseOffense(off, { ballY: FIELD.CENTER_Y });
  assert.equal(mid.wideSide, null);
  assert.equal(mid.structure, '2x2');
  assert.equal(mid.family, '2x2');
  assert.equal(mid.passStrength, 'R'); // back offset right breaks the tie
  const leftHash = analyseOffense(off, { ballY: FIELD.HASH_L });
  assert.equal(leftHash.wideSide, 'R');
  assert.equal(leftHash.boundarySide, 'L');
  assert.equal(leftHash.passStrength, 'R');
  const rightHash = analyseOffense(off, { ballY: FIELD.HASH_R });
  assert.equal(rightHash.wideSide, 'L');
  assert.equal(rightHash.passStrength, 'L');
  assert.match(rightHash.strengthReason, /wide side/);
});

test('line spots, tackle box and formation width come from the actual alignment', () => {
  const off = FIXTURES.gunTripsRight();
  const an = analyseOffense(off);
  assert.equal(an.ol.C.dy, 0);
  assert.equal(an.tackleDy.L, 3);
  assert.equal(an.tackleDy.R, -3);
  assert.equal(an.edgeDy.R, -4.5);
  assert.equal(an.formationWidth, 37);
  assert.equal(an.widest.L, 18);
  assert.equal(an.widest.R, -19);
  // shift the whole formation 2 yd left: every lateral answer follows
  const shifted = off.map((p) => Object.assign({}, p, { align: { dx: p.align.dx, dy: p.align.dy + 2 } }));
  const an2 = analyseOffense(shifted);
  assert.equal(an2.centerDy, 2);
  assert.deepEqual(ids(an2.receivers.R), ['Z', 'H', 'Y']);
  assert.equal(an2.backs[0].side, 'L');
});

test('analysis never reads routes, roles, blocks or motion', () => {
  for (const name of Object.keys(FIXTURES)) {
    const an = analyseOffense(poisoned(FIXTURES[name]()), { ballY: FIELD.HASH_L });
    assert.equal(an.eligibles.length, 5, name);
  }
});

test('manTargets: #1s first (strength first), then inside receivers, then backs', () => {
  const an = analyseOffense(FIXTURES.gunTripsRight());
  assert.deepEqual(ids(manTargets(an)), ['Z', 'X', 'H', 'Y', 'RB']);
});

test('degenerate input does not throw', () => {
  const an = analyseOffense([]);
  assert.equal(an.eligibles.length, 0);
  assert.equal(an.passStrength, 'R');
  assert.equal(an.ol.C.dy, 0);
  assert.equal(analyseOffense(undefined).isEmpty, true);
});
