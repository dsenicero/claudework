import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FRONTS, FRONT_BY_ID, getFront, DL_TECHNIQUES, techniqueDy, techniqueAlign, gapDy, alignFront, defaultRush, rushAssignment,
  LANES, SHADE, DL_DEPTH, EDGE_DEPTH, openLane,
} from '../../src/defense/fronts.js';
import { buildRoster, unitOf } from '../../src/defense/personnel.js';
import { analyseOffense } from '../../src/defense/numbering.js';
import { FIXTURES, PACKAGE_IDS } from './fixtures.js';

const trips = () => analyseOffense(FIXTURES.gunTripsRight());
const spread = () => analyseOffense(FIXTURES.gun2x2());

test('front library contains every required front with documentation', () => {
  for (const id of ['over', 'under', 'even', 'odd', 'bear', 'wide9', 'tite', 'mint']) {
    assert.ok(FRONT_BY_ID[id], id);
    assert.ok(FRONT_BY_ID[id].doc.length > 20);
  }
  assert.equal(FRONTS.length, 8);
  assert.equal(getFront('okie').id, 'odd');
  assert.equal(getFront('Penny').id, 'mint');
  assert.equal(getFront('wide-9').id, 'wide9');
  assert.equal(getFront('nope').id, 'over');
  assert.equal(getFront(undefined, 'tite').id, 'tite');
});

test('techniques are measured from the actual offensive line', () => {
  const an = spread(); // C 0, guards +-1.5, tackles +-3, no tight end
  for (const t of ['0', '1', '2i', '3', '4i', '5', '7', '9']) assert.ok(DL_TECHNIQUES[t], 'technique ' + t);
  assert.equal(techniqueDy('0', 'L', an), 0);
  assert.equal(techniqueDy('1', 'L', an), SHADE);
  assert.equal(techniqueDy('1', 'R', an), -SHADE);
  assert.equal(techniqueDy('2i', 'L', an), 1.5 - SHADE);
  assert.equal(techniqueDy('2', 'R', an), -1.5);
  assert.equal(techniqueDy('3', 'L', an), 1.5 + SHADE);
  assert.equal(techniqueDy('4i', 'R', an), -3 + SHADE);
  assert.equal(techniqueDy('4', 'L', an), 3);
  assert.equal(techniqueDy('5', 'R', an), -3 - SHADE);
  // inside-out ordering on one side
  const order = ['0', '1', '2i', '2', '3', '4i', '4', '5', '7', '9', 'wide9'].map((t) => techniqueDy(t, 'L', an));
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], 'technique order at ' + i);
  assert.deepEqual(techniqueAlign('3', 'L', an), { dx: DL_DEPTH, dy: 1.95 });
  assert.equal(techniqueAlign('9', 'L', an).dx, EDGE_DEPTH);
});

test('a wider or shifted line moves the techniques with it', () => {
  const off = FIXTURES.gun2x2().map((p) => (p.pos === 'OL' ? Object.assign({}, p, { align: { dx: p.align.dx, dy: p.align.dy * 1.2 + 1 } }) : p));
  const an = analyseOffense(off);
  assert.ok(Math.abs(techniqueDy('0', 'L', an) - 1) < 1e-9);
  assert.ok(Math.abs(techniqueDy('3', 'L', an) - (1.5 * 1.2 + 1 + SHADE)) < 1e-9);
  assert.ok(Math.abs(techniqueDy('5', 'R', an) - (-3 * 1.2 + 1 - SHADE)) < 1e-9);
});

test('tight-end techniques use the tight end when one is attached, a ghost spot otherwise', () => {
  const an = trips(); // TE right at -4.5
  assert.equal(techniqueDy('6', 'R', an), -4.5);
  assert.equal(techniqueDy('7', 'R', an), -4.5 + SHADE);
  assert.ok(techniqueDy('9', 'R', an) < -4.5);
  assert.ok(techniqueDy('9', 'L', an) > 3 + SHADE); // no TE left: outside the tackle
  assert.ok(techniqueDy('wide9', 'L', an) > techniqueDy('9', 'L', an));
});

test('gap centres', () => {
  const an = trips();
  assert.equal(gapDy('A_L', an), 0.75);
  assert.equal(gapDy('B_R', an), -2.25);
  assert.equal(gapDy('C_R', an), -3.75); // between tackle and tight end
  assert.ok(gapDy('C_L', an) > 3 && gapDy('C_L', an) < 4.5);
  assert.ok(gapDy('edge_R', an) < -4.5);
  assert.ok(gapDy('edge_L', an) > gapDy('C_L', an));
});

test('over / under put the 3 technique to / away from the strength; ends keep their sides', () => {
  const an = trips(); // run strength R (TE)
  const r = buildRoster('43');
  const over = alignFront(r, an, 'over');
  assert.equal(over.strength, 'R');
  assert.equal(over.spots.DT2.tech, '3');
  assert.equal(over.spots.DT2.side, 'R');
  assert.equal(over.spots.DT1.tech, '1');
  assert.equal(over.spots.DT1.side, 'L');
  assert.equal(over.spots.LE.side, 'R'); // the defense's left end faces the offense's right
  assert.equal(over.spots.RE.side, 'L');
  assert.equal(over.spots.LE.tech, '7'); // strong end widens onto the tight end
  assert.equal(over.spots.RE.tech, '5');
  const under = alignFront(r, an, 'under');
  assert.equal(under.spots.DT2.tech, '3');
  assert.equal(under.spots.DT2.side, 'L');
  assert.equal(under.spots.DT1.side, 'R');
  assert.equal(under.spots.SAM.tech, '9'); // SAM walks up over the tight end
  assert.equal(under.spots.SAM.standUp, true);
  assert.equal(under.spots.SAM.side, 'R');
  // strength flips with the formation
  const flipped = alignFront(r, analyseOffense(FIXTURES.gunTripsLeft()), 'over');
  assert.equal(flipped.spots.DT2.side, 'L');
});

test('even, wide 9, odd, tite, bear and mint have their signature alignments', () => {
  const an = spread();
  const r43 = buildRoster('43');
  const even = alignFront(r43, an, 'even');
  assert.equal(even.spots.DT1.tech, '2');
  assert.equal(even.spots.DT2.tech, '2');
  assert.equal(Math.abs(even.spots.DT1.dy), 1.5);
  const wide = alignFront(r43, an, 'wide9');
  assert.ok(Math.abs(wide.spots.RE.dy) > Math.abs(even.spots.RE.dy) + 1.5);
  assert.ok(Math.abs(wide.spots.LE.dy) > 5);

  const r34 = buildRoster('34');
  const odd = alignFront(r34, an, 'odd');
  assert.equal(odd.spots.NT.tech, '0');
  assert.equal(odd.spots.NT.dy, 0);
  assert.equal(odd.spots.LE.tech, '5');
  assert.equal(odd.spots.RE.tech, '5');
  assert.equal(odd.spots.SAM.standUp, true);
  assert.equal(odd.spots.JACK.standUp, true);
  assert.notEqual(odd.spots.SAM.side, odd.spots.JACK.side);
  assert.equal(odd.spots.SAM.side, odd.strength);
  assert.equal(odd.order.length, 5);
  const tite = alignFront(r34, an, 'tite');
  assert.equal(tite.spots.LE.tech, '4i');
  assert.equal(tite.spots.RE.tech, '4i');
  assert.ok(Math.abs(tite.spots.LE.dy) < 3);
  const bear = alignFront(r34, an, 'bear');
  assert.equal(bear.order.length, 5);
  const techs = bear.order.map((id) => bear.spots[id].tech).sort();
  assert.deepEqual(techs, ['0', '3', '3', '9', '9']);
  const mintN = alignFront(buildRoster('nickel'), an, 'mint');
  assert.equal(Object.keys(mintN.spots).length, 4); // four linemen, no linebacker walked up
  assert.equal(mintN.spots.DT1.tech, '0');
  const mintD = alignFront(buildRoster('dollar'), an, 'mint');
  assert.equal(Object.keys(mintD.spots).length, 3); // light box: three down, nobody else on the line
});

test('every front x every package: all linemen placed, spaced, with distinct valid lanes and one contain per side', () => {
  for (const fx of ['gunTripsRight', 'gun2x2', 'iForm', 'bunchRight']) {
    const an = analyseOffense(FIXTURES[fx]());
    const packs = PACKAGE_IDS.concat([{ dl: 5, lb: 2, db: 4 }, { dl: 2, lb: 4, db: 5 }, { dl: 6, lb: 1, db: 4 }, { dl: 1, lb: 4, db: 6 }]);
    for (const pk of packs) {
      const roster = buildRoster(pk);
      for (const f of FRONTS) {
        const tag = `${fx}/${typeof pk === 'string' ? pk : JSON.stringify(pk)}/${f.id}`;
        const fr = alignFront(roster, an, f.id);
        const dl = roster.filter((p) => unitOf(p) === 'DL');
        for (const p of dl) assert.ok(fr.spots[p.id], tag + ' places ' + p.id);
        const placed = fr.order.map((id) => fr.spots[id]);
        const lanes = placed.map((s) => s.lane);
        assert.equal(new Set(lanes).size, lanes.length, tag + ' distinct lanes ' + lanes.join(','));
        for (const s of placed) {
          assert.ok(LANES.includes(s.lane), tag + ' lane ' + s.lane);
          assert.ok(s.dx >= 0.75 && s.dx <= 1.5, tag + ' depth');
          assert.ok(Math.abs(s.dy) < 9, tag + ' lateral ' + s.dy);
          assert.equal(s.lane.slice(-1), s.side, tag + ' lane side');
        }
        const sorted = placed.map((s) => s.dy).sort((a, b) => a - b);
        for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i] - sorted[i - 1] >= 0.89, tag + ' spacing ' + sorted.join(','));
        for (const side of ['L', 'R']) {
          assert.ok(placed.filter((s) => s.side === side && s.contain).length <= 1, tag + ' contain ' + side);
        }
        for (const id of fr.order) assert.equal(fr.spots[id].standUp, unitOf(roster.find((p) => p.id === id)) !== 'DL', tag);
      }
    }
  }
});

test('default rush: one contract rush assignment per down lineman, ends contain', () => {
  const an = trips();
  const r = buildRoster('nickel');
  const rush = defaultRush(r, an, 'over');
  assert.deepEqual(Object.keys(rush).sort(), ['DT1', 'DT2', 'LE', 'RE']);
  assert.deepEqual(rush.RE, { type: 'rush', lane: 'edge_L', delay: 0, move: 'auto', contain: true });
  assert.deepEqual(rush.LE, { type: 'rush', lane: 'edge_R', delay: 0, move: 'auto', contain: true });
  assert.deepEqual(rush.DT2, { type: 'rush', lane: 'B_R', delay: 0, move: 'auto' });
  assert.deepEqual(rush.DT1, { type: 'rush', lane: 'A_L', delay: 0, move: 'auto' });
  const r34 = defaultRush(buildRoster('34'), an, 'odd');
  assert.deepEqual(Object.keys(r34).sort(), ['LE', 'NT', 'RE']); // stand-up backers are not default rushers
  assert.deepEqual(rushAssignment({ lane: 'B_L', contain: false }, { move: 'power', delay: 0.5 }), { type: 'rush', lane: 'B_L', delay: 0.5, move: 'power' });
  assert.equal(openLane(['A_L', 'B_L'], { A_L: true }), 'B_L');
  assert.equal(openLane(['A_L'], { A_L: true }), 'A_L');
});

test('fronts work without any offensive analysis', () => {
  const fr = alignFront(buildRoster('43'), null, 'over');
  assert.equal(fr.order.length, 4);
  assert.equal(techniqueDy('5', 'L', null), 3 + SHADE);
});
