import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import { buildAlignment } from '../../src/offense/formations.js';
import { checkFormation, eligibleReceivers, isEligible, lineEnds, summarizeLegality, VIOLATION_CODES } from '../../src/offense/legality.js';
import { resolveRoute } from '../../src/offense/routes.js';
import { applyMotion } from '../../src/offense/motion.js';

const base = () => buildAlignment('gun_trips_r', '11');
const edit = (players, id, patch) => players.map((p) => (p.id === id ? { ...p, ...patch } : p));
const codes = (res) => res.violations.map((v) => v.code);
const has = (res, code, id) => res.violations.some((v) => v.code === code && (id === undefined || v.playerIds.includes(id)));

test('a library formation is legal with no violations', () => {
  const res = checkFormation(base());
  assert.equal(res.legal, true);
  assert.equal(res.blocked, false);
  assert.deepEqual(res.violations, []);
  assert.equal(res.onLineCount, 7);
  assert.deepEqual(res.eligibleIds.slice().sort(), ['H', 'RB', 'X', 'Y', 'Z']);
  assert.equal(summarizeLegality(res), 'Legal formation');
});

test('player count', () => {
  const ten = base().slice(0, 10);
  const r = checkFormation(ten);
  assert.ok(has(r, 'player_count'));
  assert.equal(r.legal, false);
  const twelve = base().concat([{ ...base()[10], id: 'RB2', align: { dx: -5, dy: -1.6 } }]);
  assert.ok(has(checkFormation(twelve), 'player_count'));
  assert.ok(has(checkFormation([]), 'player_count'));
});

test('duplicate ids and missing quarterback', () => {
  const dup = edit(base(), 'H', { id: 'Z' });
  assert.ok(has(checkFormation(dup), 'duplicate_id', 'Z'));
  const noQb = edit(base(), 'QB', { pos: 'RB' });
  assert.ok(has(checkFormation(noQb), 'no_quarterback'));
});

test('fewer than seven on the line', () => {
  const r = checkFormation(edit(base(), 'Z', { onLine: false, align: { dx: -1.5, dy: -18 } }));
  assert.ok(has(r, 'too_few_on_line'));
  assert.equal(r.legal, false);
  assert.equal(r.onLineCount, 6);
});

test('ends of the line must be eligible: uncovered lineman', () => {
  // take X off the line: LT becomes the left end of the line
  const pl = edit(edit(base(), 'X', { onLine: false, align: { dx: -1.5, dy: 17 } }), 'H', { onLine: true, align: { dx: -0.5, dy: -11.5 } });
  const r = checkFormation(pl);
  assert.ok(has(r, 'uncovered_lineman', 'LT'));
  assert.equal(r.legal, false);
  assert.equal(lineEnds(pl).L.id, 'LT');
});

test('covered-up receiver is flagged, becomes ineligible, and may not run a route', () => {
  const pl = edit(base(), 'H', { onLine: true, align: { dx: -0.5, dy: -11.5 } });
  const r = checkFormation(pl);
  assert.ok(has(r, 'covered_receiver', 'H'));
  assert.equal(r.violations.find((v) => v.code === 'covered_receiver').severity, 'warning');
  assert.equal(r.legal, true, 'covering a receiver is legal by itself');
  assert.ok(!eligibleReceivers(pl).includes('H'));
  assert.equal(isEligible(pl, 'Z'), true);
  const withRoute = edit(pl, 'H', { role: 'route', route: resolveRoute('slant', pl.find((p) => p.id === 'H')) });
  const r2 = checkFormation(withRoute);
  assert.ok(has(r2, 'ineligible_route', 'H'));
  assert.equal(r2.legal, false);
  const lineman = edit(base(), 'LG', { role: 'route', route: resolveRoute('go', base()[2]) });
  assert.ok(has(checkFormation(lineman), 'ineligible_route', 'LG'));
});

test('ineligible numbers and positions', () => {
  const r = checkFormation(edit(base(), 'X', { num: 68 }));
  assert.ok(has(r, 'ineligible_number', 'X'));
  assert.equal(r.legal, false);
  assert.ok(!eligibleReceivers(edit(base(), 'X', { num: 68 })).includes('X'));
  assert.ok(has(checkFormation(edit(base(), 'RB', { num: 55 })), 'ineligible_number', 'RB'));
  assert.ok(!eligibleReceivers(base()).includes('QB'));
  assert.ok(!eligibleReceivers(base()).includes('C'));
  const olBack = edit(base(), 'RG', { onLine: false, align: { dx: -3, dy: -1.1 } });
  const r3 = checkFormation(olBack);
  assert.ok(has(r3, 'lineman_in_backfield', 'RG'));
});

test('depth rules: off-line players at least a yard deep, on-line players within a yard, nobody beyond the LOS', () => {
  assert.ok(has(checkFormation(edit(base(), 'H', { align: { dx: -0.6, dy: -11.5 } })), 'off_line_depth', 'H'));
  assert.ok(!has(checkFormation(edit(base(), 'H', { align: { dx: -1, dy: -11.5 } })), 'off_line_depth'));
  assert.ok(has(checkFormation(edit(base(), 'X', { align: { dx: -2, dy: 17 } })), 'not_on_line', 'X'));
  const off = checkFormation(edit(base(), 'Z', { align: { dx: 0.4, dy: -18 } }));
  assert.ok(has(off, 'beyond_los', 'Z'));
  assert.equal(off.legal, false);
  // QB under centre is exempt from the one-yard rule
  const uc = buildAlignment('singleback', '11');
  assert.ok(uc.find((p) => p.id === 'QB').align.dx > -1.5);
  assert.deepEqual(codes(checkFormation(uc)), []);
});

test('out of bounds depends on the ball spot', () => {
  const wide = edit(base(), 'X', { align: { dx: -0.5, dy: 25 } });
  assert.ok(!has(checkFormation(wide, { ballY: FIELD.CENTER_Y }), 'out_of_bounds'));
  const r = checkFormation(wide, { ballY: FIELD.HASH_L });
  assert.ok(has(r, 'out_of_bounds', 'X'));
  assert.equal(r.legal, false);
});

test('overlapping players produce a warning', () => {
  const r = checkFormation(edit(base(), 'H', { align: { dx: -1.5, dy: -6.2 } }));
  assert.ok(has(r, 'overlap', 'H') && has(r, 'overlap', 'Y'));
});

test('illegal motion is reported through checkFormation', () => {
  const pl = base();
  const two = applyMotion(applyMotion(pl, 'H', 'jet'), 'Y', 'jet');
  assert.ok(has(checkFormation(two), 'motion_multiple'));
  const fwd = edit(pl, 'H', { motion: { type: 'jet', points: [{ dx: -4, dy: -8 }, { dx: -1.5, dy: -6 }], snapOnMotion: true } });
  assert.ok(has(checkFormation(fwd), 'motion_forward', 'H'));
  const onLine = applyMotion(pl, 'Z', 'jet');
  assert.ok(has(checkFormation(onLine), 'motion_on_line', 'Z'));
  const ol = edit(pl, 'LT', { motion: { type: 'shift', points: [{ dx: -0.7, dy: 3 }], snapOnMotion: false } });
  assert.ok(has(checkFormation(ol), 'motion_ineligible', 'LT'));
  const legal = applyMotion(pl, 'H', 'jet');
  assert.equal(checkFormation(legal).legal, true);
  // a shift is judged where the player ends up: shifting the only left end off... X shifted beyond the LOS
  const badShift = edit(pl, 'H', { motion: { type: 'shift', points: [{ dx: 0.5, dy: -9 }], snapOnMotion: false } });
  const r = checkFormation(badShift);
  assert.ok(has(r, 'beyond_los', 'H') && has(r, 'motion_bad_path', 'H'));
});

test('sandbox mode reports every violation but never blocks', () => {
  const bad = edit(edit(base(), 'Z', { onLine: false, align: { dx: 0.5, dy: -30 } }), 'X', { num: 70 });
  const strict = checkFormation(bad, { sandbox: false });
  const sand = checkFormation(bad, { sandbox: true });
  assert.equal(strict.legal, false);
  assert.equal(strict.blocked, true);
  assert.equal(sand.legal, false, 'still clearly identified as illegal');
  assert.equal(sand.blocked, false);
  assert.equal(sand.sandbox, true);
  assert.deepEqual(sand.violations, strict.violations);
  assert.ok(sand.violations.length >= 4);
  assert.match(summarizeLegality(sand), /Illegal formation .*sandbox: not enforced/);
  for (const v of sand.violations) {
    assert.ok(v.code in VIOLATION_CODES, v.code);
    assert.ok(Array.isArray(v.playerIds) && typeof v.message === 'string' && v.message.length > 10);
    assert.equal(v.severity, VIOLATION_CODES[v.code]);
  }
});
