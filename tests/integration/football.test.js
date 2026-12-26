// Football sanity of the Phase-1 data, as a coach would check a diagram: who lines up where, and which way routes
// break. Frame: +x downfield, +y = the offense's LEFT, dy relative to the ball.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildPlay, defaultPlay } from '../../src/offense/playbuilder.js';
import { FORMATION_IDS, getFormation, supportedPersonnel } from '../../src/offense/formations.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { COVERAGE_IDS, isRusher, countDeepZones } from '../../src/defense/coverages.js';
import { PACKAGES, defaultFrontFor } from '../../src/defense/personnel.js';
import { resolveParams } from '../../src/core/params.js';
import { solveLaunch } from '../../src/sim/ball.js';

function byId(list) {
  const m = {};
  for (const p of list) m[p.id] = p;
  return m;
}

function routeEnd(p) {
  const q = p.route.points[p.route.points.length - 1];
  return { dx: p.align.dx + q.dx, dy: p.align.dy + q.dy };
}

function breakPoint(p) {
  const q = p.route.points[0];
  return { dx: p.align.dx + q.dx, dy: p.align.dy + q.dy };
}

function assignmentsOf(play) {
  const m = {};
  for (const p of play.defense.players) m[p.id] = p.assignment;
  return m;
}

test('demo play: 11 personnel Gun Trips Right - seven on the line, trips to the right, back next to the QB', () => {
  const play = defaultPlay();
  const o = byId(play.offense.players);
  assert.equal(play.offense.personnel, '11');
  assert.equal(play.offense.formationId, 'gun_trips_r');
  for (const id of ['LT', 'LG', 'C', 'RG', 'RT']) {
    assert.ok(o[id].onLine && o[id].align.dx >= -1 && o[id].align.dx < 0, `${id} on the line`);
    assert.equal(o[id].role, 'block');
  }
  // the line reads LT .. RT from the offense's left (+y) to its right (-y), centre on the ball
  assert.ok(o.LT.align.dy > o.LG.align.dy && o.LG.align.dy > o.C.align.dy && o.C.align.dy > o.RG.align.dy && o.RG.align.dy > o.RT.align.dy);
  assert.equal(o.C.align.dy, 0);
  assert.equal(play.offense.players.filter((p) => p.onLine).length, 7);
  // trips right = three receivers at negative dy, outside-in Z, H, Y; X alone on the left
  assert.ok(o.Z.align.dy < o.H.align.dy && o.H.align.dy < o.Y.align.dy && o.Y.align.dy < o.RT.align.dy);
  assert.ok(o.X.align.dy > 12);
  assert.ok(o.Z.align.dy < -12);
  assert.ok(o.QB.align.dx <= -4.5 && o.QB.align.dy === 0, 'shotgun QB');
  assert.ok(Math.abs(o.RB.align.dx - o.QB.align.dx) < 1.5 && Math.abs(o.RB.align.dy) < 3, 'back offset beside the QB');
});

test('demo play: Dagger routes break the right way', () => {
  const play = defaultPlay();
  const o = byId(play.offense.players);
  // #3 clears vertically up the seam
  assert.equal(o.Y.route.name, 'seam');
  assert.ok(routeEnd(o.Y).dx >= 25 && Math.abs(routeEnd(o.Y).dy - o.Y.align.dy) < 3);
  // #1 dig: 12-18 yd stem, then flat and INSIDE (toward the ball: dy rises for a receiver on the right)
  assert.equal(o.Z.route.name, 'dig');
  const stem = breakPoint(o.Z);
  assert.ok(stem.dx >= 12 && stem.dx <= 18 && Math.abs(stem.dy - o.Z.align.dy) < 1);
  assert.ok(routeEnd(o.Z).dy > o.Z.align.dy + 8, 'dig breaks inside');
  assert.ok(Math.abs(routeEnd(o.Z).dx - stem.dx) < 1.5, 'dig is flat');
  // #2 shallow: under 7 yd deep and all the way ACROSS the formation
  assert.equal(o.H.route.name, 'shallow_cross');
  assert.ok(routeEnd(o.H).dx <= 7 && routeEnd(o.H).dy > 5, 'shallow crosses the ball');
  // backside X comeback: deep stem, comes BACK and OUTSIDE (toward his own sideline: +y on the left)
  assert.equal(o.X.route.name, 'comeback');
  assert.ok(breakPoint(o.X).dx >= 13);
  assert.ok(routeEnd(o.X).dx < breakPoint(o.X).dx && routeEnd(o.X).dy > o.X.align.dy, 'comeback works back outside');
  // the back checks protection first (integrity rule 7) and is the checkdown
  assert.equal(o.RB.role, 'check_release');
  assert.ok(o.RB.route.releaseDelay >= 0.5);
  const prog = play.offense.qb.progression;
  assert.equal(prog[prog.length - 1].targetId, 'RB');
  assert.equal(prog[prog.length - 1].kind, 'checkdown');
  assert.deepEqual(prog.map((r) => r.targetId).sort(), ['H', 'RB', 'X', 'Y', 'Z']);
});

test('demo play: Nickel Cover 3 - corners over #1, post safety deep, backers in the box, four rush', () => {
  const play = defaultPlay();
  const o = byId(play.offense.players);
  const d = byId(play.defense.players);
  assert.equal(play.defense.personnel, 'nickel');
  assert.equal(play.defense.coverageId, 'cover3');
  // corners: CB1 on the offense's left over X, CB2 on the right over Z, off at the cushion, deep thirds
  assert.ok(Math.abs(d.CB1.align.dy - o.X.align.dy) <= 1.5 && Math.abs(d.CB2.align.dy - o.Z.align.dy) <= 1.5);
  assert.ok(d.CB1.align.dx >= 5 && d.CB1.align.dx <= 9 && d.CB2.align.dx >= 5 && d.CB2.align.dx <= 9);
  assert.equal(d.CB1.assignment.zone, 'deep_third_L');
  assert.equal(d.CB2.assignment.zone, 'deep_third_R');
  // one-high: the free safety is the deepest defender, near the middle
  assert.equal(d.FS.assignment.zone, 'deep_third_M');
  assert.ok(d.FS.align.dx >= 11 && Math.abs(d.FS.align.dy) <= 3);
  for (const p of play.defense.players) if (p.id !== 'FS') assert.ok(p.align.dx < d.FS.align.dx, `${p.id} is deeper than the post safety`);
  assert.equal(countDeepZones(assignmentsOf(play)), 3);
  // four down linemen on the ball inside the tackles' shoulders + 1, all rushing; ends outside the tackles
  const dl = ['LE', 'DT1', 'DT2', 'RE'];
  for (const id of dl) {
    assert.ok(d[id].align.dx <= 1.2 && Math.abs(d[id].align.dy) <= 3.5, `${id} on the line`);
    assert.ok(isRusher(d[id].assignment), `${id} rushes`);
  }
  assert.equal(play.defense.players.filter((p) => isRusher(p.assignment)).length, 4);
  // LE is the DEFENSE's left end = the offense's right (-y)
  assert.ok(d.LE.align.dy < o.RT.align.dy && d.RE.align.dy > o.LT.align.dy);
  // linebackers 4-6 yd deep inside the box; nickel walked out over the slot
  for (const id of ['MIKE', 'WILL']) assert.ok(d[id].align.dx >= 4 && d[id].align.dx <= 6 && Math.abs(d[id].align.dy) <= 5, `${id} in the box`);
  assert.ok(Math.abs(d.MIKE.align.dy - d.WILL.align.dy) >= 2.4);
  assert.ok(Math.abs(d.NB.align.dy - o.H.align.dy) <= 2 && d.NB.align.dx <= 6, 'nickel over the #2 slot');
  // four underneath droppers
  const under = play.defense.players.filter((p) => p.assignment.type === 'zone' && !/^deep/.test(p.assignment.zone));
  assert.equal(under.length, 4);
});

test('Tampa 2 vs conventional Cover 2: two-high shell, squat corners, and only the Tampa MIKE runs the deep middle', () => {
  const c2 = byId(defaultPlay({ defense: { coverageId: 'cover2' } }).defense.players);
  const t2 = byId(defaultPlay({ defense: { coverageId: 'tampa2' } }).defense.players);
  for (const d of [c2, t2]) {
    assert.equal(d.FS.assignment.zone.slice(0, 9), 'deep_half');
    assert.equal(d.SS.assignment.zone.slice(0, 9), 'deep_half');
    assert.notEqual(d.FS.assignment.zone, d.SS.assignment.zone);
    assert.ok(d.FS.align.dx >= 10 && d.SS.align.dx >= 10);
    assert.ok(d.FS.align.dy * d.SS.align.dy < 0, 'safeties split the field');
    assert.ok(/flat/.test(d.CB1.assignment.zone) && /flat/.test(d.CB2.assignment.zone));
    assert.ok(d.CB1.align.dx <= 6 && d.CB2.align.dx <= 6, 'corners squat');
  }
  assert.equal(t2.MIKE.assignment.zone, 'tampa_middle');
  assert.notEqual(c2.MIKE.assignment.zone, 'tampa_middle');
  assert.ok(t2.MIKE.assignment.landmark.dx >= c2.MIKE.assignment.landmark.dx + 5, 'Tampa MIKE landmark is much deeper');
});

test('Quarters Match: four across pattern-matching deep, corners and safeties paired by side', () => {
  const play = defaultPlay({ defense: { coverageId: 'quarters_match' } });
  const d = byId(play.defense.players);
  for (const id of ['CB1', 'CB2']) assert.equal(d[id].assignment.rule, 'q_corner');
  for (const id of ['FS', 'SS']) {
    assert.equal(d[id].assignment.rule, 'q_safety');
    assert.ok(d[id].align.dx >= 8 && d[id].align.dx <= 13);
  }
  assert.equal(d.CB1.assignment.side, 'L');
  assert.equal(d.CB2.assignment.side, 'R');
  assert.notEqual(d.FS.assignment.side, d.SS.assignment.side);
  assert.equal(d.SS.assignment.side, 'R', 'strong safety to the trips');
  assert.equal(play.defense.players.filter((p) => isRusher(p.assignment)).length, 4);
});

test('Cover 0 Blitz vs Empty: six rush, five in press man on the five eligibles, nobody deep', () => {
  const play = buildPlay({ formationId: 'gun_empty', personnel: '11', conceptId: 'four_verticals', defense: { personnel: 'nickel', coverageId: 'cover0_blitz' } });
  const o = byId(play.offense.players);
  const eligibles = play.offense.players.filter((p) => p.pos !== 'OL' && p.pos !== 'QB');
  assert.ok(eligibles.every((p) => Math.abs(p.align.dy) > 4), 'empty backfield: every eligible is detached');
  const rush = play.defense.players.filter((p) => isRusher(p.assignment));
  const man = play.defense.players.filter((p) => p.assignment.type === 'man');
  assert.equal(rush.length, 6);
  assert.equal(man.length, 5);
  assert.deepEqual(man.map((p) => p.assignment.targetId).sort(), eligibles.map((p) => p.id).sort());
  for (const p of man) {
    const t = o[p.assignment.targetId];
    assert.equal(p.assignment.technique, 'press');
    assert.ok(p.align.dx <= 2 && Math.abs(p.align.dy - t.align.dy) <= 1.5, `${p.id} presses ${t.id}`);
  }
  assert.equal(countDeepZones(assignmentsOf(play)), 0);
  for (const p of play.defense.players) assert.ok(p.align.dx <= 4, `${p.id} is off the ball in an all-out pressure look`);
  // four verticals: everyone ends at least 25 yd downfield
  for (const p of eligibles) assert.ok(routeEnd(p).dx >= 25, `${p.id} runs vertical`);
});

test('I-Formation vs 4-3: under centre, backs stacked, SAM to the tight end, three backers spaced across the box', () => {
  for (const [formationId, s] of [['i_form', -1], ['i_form_l', 1]]) {
    const play = buildPlay({ formationId, personnel: '21', conceptId: 'flood', defense: { personnel: '43', coverageId: 'cover3' } });
    const o = byId(play.offense.players);
    const d = byId(play.defense.players);
    assert.ok(o.QB.align.dx > -2, 'QB under centre');
    assert.ok(Math.abs(o.FB.align.dy) < 0.5 && Math.abs(o.RB.align.dy) < 0.5 && o.RB.align.dx < o.FB.align.dx && o.FB.align.dx < o.QB.align.dx, 'I backs');
    assert.ok(o.Y.onLine && s * o.Y.align.dy > 2.5 && s * o.Y.align.dy < 5, 'in-line tight end on the strong side');
    assert.equal(play.defense.frontId, defaultFrontFor('43'));
    const lbs = [d.SAM, d.MIKE, d.WILL];
    for (const p of lbs) assert.ok(p.align.dx >= 4 && p.align.dx <= 6 && Math.abs(p.align.dy) <= 6, `${p.id} in the box`);
    assert.ok(s * d.SAM.align.dy > 0, 'SAM to the tight-end side');
    assert.ok(s * d.WILL.align.dy < 0, 'WILL away from it');
    assert.ok(s * d.MIKE.align.dy < s * d.SAM.align.dy && s * d.MIKE.align.dy > s * d.WILL.align.dy, 'MIKE between them');
    const ys = lbs.map((p) => p.align.dy).sort((a, b) => a - b);
    assert.ok(ys[1] - ys[0] >= 2.39 && ys[2] - ys[1] >= 2.39, `linebackers are bunched: ${ys}`);
    assert.equal(play.defense.players.filter((p) => p.pos === 'DE' || p.pos === 'DT').length, 4);
    // Flood: three levels to the strong side (deep clear, intermediate out, flat)
    const strong = play.offense.players.filter((p) => p.route && s * routeEnd(p).dy > 5);
    assert.ok(strong.length >= 3, 'three receivers flood the strong side');
  }
});

test('a package without an explicit front gets its own default front (3-4 is an odd front with a nose over the centre)', () => {
  for (const pk of PACKAGES) {
    const play = buildPlay({ defense: { personnel: pk.id, coverageId: 'cover3' } });
    assert.equal(play.defense.frontId, defaultFrontFor(pk.id), pk.id);
  }
  const d = byId(buildPlay({ formationId: 'singleback', personnel: '12', defense: { personnel: '34', coverageId: 'cover2' } }).defense.players);
  assert.ok(Math.abs(d.NT.align.dy) <= 0.6, 'nose tackle over the centre');
  assert.ok(d.LE.align.dy < -2 && d.RE.align.dy > 2, 'five-technique ends');
  assert.ok(d.JACK.align.dx <= 1.5 && d.SAM.align.dx <= 1.5 && d.JACK.align.dy * d.SAM.align.dy < 0, 'edge backers on the line, one each side');
  // an explicit front always wins
  assert.equal(buildPlay({ defense: { personnel: '34', frontId: 'under', coverageId: 'cover2' } }).defense.frontId, 'under');
  assert.equal(defaultPlay().defense.frontId, 'over');
});

test('every "_l" formation is the exact mirror image of its twin, concept included (also for balanced sets)', () => {
  const r1 = (v) => Math.round(v * 10) / 10 + 0;
  let pairs = 0;
  for (const id of FORMATION_IDS) {
    const f = getFormation(id);
    if (!f.mirrorOf) continue;
    pairs++;
    for (const personnel of supportedPersonnel(id)) {
      for (const conceptId of CONCEPT_IDS) {
        const a = buildPlay({ formationId: f.mirrorOf, personnel, conceptId }).offense;
        const b = buildPlay({ formationId: id, personnel, conceptId }).offense;
        const sig = (off, sg) => off.players.filter((p) => p.pos !== 'OL').map((p) => `${p.id}@${r1(p.align.dx)},${r1(sg * p.align.dy)}:${p.role}:${p.route ? p.route.name + p.route.points.map((q) => `${r1(q.dx)},${r1(sg * q.dy)}`).join(';') : ''}`).sort().join('|');
        assert.equal(sig(b, -1), sig(a, 1), `${id} / ${personnel} / ${conceptId}`);
        assert.deepEqual(b.qb.progression.map((x) => x.targetId), a.qb.progression.map((x) => x.targetId), `${id} / ${personnel} / ${conceptId} progression`);
      }
    }
  }
  assert.ok(pairs >= 10);
});

test('every coverage has a sane structure against the demo formation', () => {
  const expectDeep = { cover0: 0, cover0_blitz: 0, cover1: 1, cover1_robber: 1, cover2: 2, cover2_man: 2, tampa2: 2, cover3: 3, cover3_buzz: 3, cover3_sky: 3, cover3_cloud: 3, cover4_drop: 4, cover6: 3 };
  for (const coverageId of COVERAGE_IDS) {
    const play = defaultPlay({ defense: { coverageId } });
    const rush = play.defense.players.filter((p) => isRusher(p.assignment)).length;
    assert.ok(rush >= 4 && rush <= 6, `${coverageId}: ${rush} rushers`);
    if (expectDeep[coverageId] !== undefined) assert.equal(countDeepZones(assignmentsOf(play)), expectDeep[coverageId], `${coverageId} deep zones`);
    // both wide receivers always have a corner lined up across from them
    const o = byId(play.offense.players);
    const d = byId(play.defense.players);
    assert.ok(Math.abs(d.CB1.align.dy - o.X.align.dy) <= 2, `${coverageId}: CB1 over X`);
    assert.ok(Math.abs(d.CB2.align.dy - o.Z.align.dy) <= 2, `${coverageId}: CB2 over Z`);
  }
});

test('default ball physics: a strong arm reaches a 50-yard throw, an average one 40, nobody throws 80', () => {
  const P = resolveParams();
  // solveLaunch(P, dist, releaseHeight, catchHeight, speed) -> { ok, angle, time }
  assert.equal(solveLaunch(P, 40, 2.2, 1.4, 24).ok, true, '40 yd at 24 yd/s must be in range');
  const deep = solveLaunch(P, 50, 2.2, 1.4, 26);
  assert.equal(deep.ok, true, '50 yd at 26 yd/s must be in range');
  assert.ok(deep.time > 2 && deep.time < 4.5, `50-yard hang time ${deep.time}`);
  assert.equal(solveLaunch(P, 80, 2.2, 1.4, 26).ok, false, '80 yd must be out of range');
  // a 20-yard bullet stays a line drive
  const dig = solveLaunch(P, 20, 2.2, 1.4, 25);
  assert.ok(dig.ok && dig.angle < 0.3 && dig.time < 1.0, `20-yard throw: angle ${dig.angle}, time ${dig.time}`);
});
