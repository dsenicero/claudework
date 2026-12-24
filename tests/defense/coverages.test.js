import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COVERAGES, COVERAGE_BY_ID, COVERAGE_IDS, getCoverage, applyDefense, buildDefense, resolveDefense, describeAssignment,
  describeDefense, matchRuleSpec, MATCH_RULES, MATCH_WHEN, MATCH_THEN, isRusher, countRushers, countDeepZones, validateAssignment,
  completeAssignment, uncoveredEligibles, targetsPlayer,
} from '../../src/defense/coverages.js';
import { buildRoster, unitOf, getPackage } from '../../src/defense/personnel.js';
import { analyseOffense } from '../../src/defense/numbering.js';
import { ZONE_IDS, zoneContains, customPolyZone } from '../../src/defense/zones.js';
import { FIELD } from '../../src/core/constants.js';
import { FIXTURES, PACKAGE_IDS, poisoned } from './fixtures.js';

const REQUIRED = ['cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover3_buzz', 'cover3_sky',
  'cover4_drop', 'quarters_match', 'cover6', 'cover0_blitz', 'zone_blitz'];
const MAN = ['cover0', 'cover1', 'cover1_robber', 'cover2_man', 'cover0_blitz'];
const DEEP = { cover0: 0, cover0_blitz: 0, cover1: 1, cover1_robber: 1, cover2: 2, cover2_man: 2, tampa2: 2, cover3: 3, cover3_buzz: 3,
  cover3_sky: 3, cover3_cloud: 3, cover4_drop: 4, quarters_match: 4, cover6: 3, zone_blitz: 3 };
const LANES = ['A_L', 'A_R', 'B_L', 'B_R', 'C_L', 'C_R', 'edge_L', 'edge_R'];

function expectedRushers(cov, roster) {
  if (cov === 'cover0' || cov === 'zone_blitz') return 5;
  if (cov === 'cover0_blitz') return 6;
  const dl = roster.filter((p) => unitOf(p) === 'DL').length;
  if (dl >= 4) return dl;
  return roster.some((p) => p.pos === 'OLB') ? 4 : 3;
}

// independent contract-shape check (does not use the module's own validator)
function checkShape(a, tag, offIds) {
  assert.ok(a && typeof a === 'object', tag + ' has an assignment');
  const pt = (p) => p && Number.isFinite(p.dx) && Number.isFinite(p.dy);
  switch (a.type) {
    case 'rush':
      assert.ok(LANES.includes(a.lane), tag + ' lane');
      assert.equal(a.delay, 0, tag);
      assert.ok(['auto', 'power', 'finesse'].includes(a.move), tag + ' move');
      break;
    case 'blitz':
      assert.ok(LANES.includes(a.lane), tag + ' lane');
      assert.ok(Number.isFinite(a.delay) && a.delay >= 0, tag + ' delay');
      break;
    case 'man':
      assert.ok(offIds.includes(a.targetId), tag + ' target ' + a.targetId);
      assert.ok(['press', 'off', 'trail'].includes(a.technique), tag + ' technique');
      assert.ok(['inside', 'outside', 'head'].includes(a.leverage), tag + ' leverage');
      assert.ok(a.cushion >= 1 && a.cushion <= 15, tag + ' cushion');
      break;
    case 'zone':
      assert.ok(ZONE_IDS.includes(a.zone), tag + ' zone id ' + a.zone);
      assert.ok(pt(a.landmark), tag + ' landmark');
      assert.ok(a.width > 0 && a.depth > 0, tag + ' size');
      assert.ok(zoneContains(a, a.landmark.dx, a.landmark.dy), tag + ' landmark inside zone');
      break;
    case 'match':
      assert.ok(['q_corner', 'q_safety', 'q_apex', 'q_hook'].includes(a.rule), tag + ' rule');
      assert.ok(a.side === 'L' || a.side === 'R', tag + ' side');
      assert.ok(pt(a.landmark), tag + ' landmark');
      break;
    case 'spy':
      assert.equal(a.targetId, 'QB', tag);
      assert.ok(a.depth > 0, tag);
      break;
    case 'double':
      assert.ok(offIds.includes(a.targetId), tag + ' target');
      assert.ok(['over', 'under', 'inside', 'outside'].includes(a.role), tag);
      break;
    default:
      assert.fail(tag + ' unknown type ' + a.type);
  }
}

function build(fx, pk, cov, extra, sit) {
  const off = FIXTURES[fx]();
  const defense = buildDefense(Object.assign({ personnel: pk, coverageId: cov }, extra || {}), off, sit || { losX: 35, ballY: FIELD.CENTER_Y });
  const asg = {};
  for (const p of defense.players) asg[p.id] = p.assignment;
  return { off, defense, asg, an: analyseOffense(off, { ballY: (sit && sit.ballY) || FIELD.CENTER_Y }) };
}

test('registry: every required coverage with label, family, shell, description and a plain-English rule set', () => {
  for (const id of REQUIRED) assert.ok(COVERAGE_BY_ID[id], 'missing ' + id);
  assert.deepEqual(COVERAGE_IDS, COVERAGES.map((c) => c.id));
  assert.equal(new Set(COVERAGE_IDS).size, COVERAGE_IDS.length);
  for (const c of COVERAGES) {
    assert.ok(c.label && c.description.length > 15, c.id);
    assert.ok(c.ruleDoc.length > 120, c.id + ' ruleDoc');
    assert.ok(['man', 'zone', 'match', 'pressure'].includes(c.family), c.id);
    assert.ok(['0', '1-high', '2-high'].includes(c.shell), c.id);
    assert.equal(typeof c.assign, 'function');
  }
  assert.equal(COVERAGE_BY_ID.cover2.shell, '2-high');
  assert.equal(COVERAGE_BY_ID.cover3.shell, '1-high');
  assert.equal(COVERAGE_BY_ID.cover0.shell, '0');
  assert.equal(getCoverage('Tampa 2').id, 'tampa2');
  assert.equal(getCoverage('quarters').id, 'quarters_match');
  assert.equal(getCoverage('Cover-3').id, 'cover3');
  assert.equal(getCoverage('cover4').id, 'cover4_drop');
  assert.equal(getCoverage('fire zone').id, 'zone_blitz');
  assert.equal(getCoverage('???').id, 'cover3');
});

test('matrix: every coverage x package x formation gives 11 valid assignments, the right rush count and deep-zone count', () => {
  let combos = 0;
  for (const fx of Object.keys(FIXTURES)) {
    for (const pk of PACKAGE_IDS) {
      for (const cov of COVERAGE_IDS) {
        const { off, defense, asg, an } = build(fx, pk, cov);
        const tag0 = `${fx}/${pk}/${cov}`;
        const offIds = off.map((p) => p.id);
        assert.equal(defense.players.length, 11, tag0);
        assert.equal(Object.keys(asg).length, 11, tag0);
        for (const p of defense.players) {
          const tag = `${tag0}/${p.id}`;
          checkShape(p.assignment, tag, offIds);
          assert.equal(validateAssignment(p.assignment), null, tag + ' validator');
          assert.ok(describeAssignment(p.assignment).length > 4, tag + ' describe');
          assert.ok(Number.isFinite(p.align.dx) && Number.isFinite(p.align.dy), tag + ' align');
          assert.ok(p.align.dx >= 0.75 && 35 + p.align.dx < 120, tag + ' x in bounds');
          const y = FIELD.CENTER_Y + p.align.dy;
          assert.ok(y > 1 && y < FIELD.WIDTH - 1, tag + ' y in bounds');
          // no lineman is ever asked to play man or deep zone
          if (unitOf(p) === 'DL') assert.ok(isRusher(p.assignment) || (cov === 'zone_blitz' && p.assignment.zone && /^hook_/.test(p.assignment.zone)), tag);
        }
        assert.equal(countRushers(asg), expectedRushers(cov, defense.players), tag0 + ' rushers');
        assert.equal(countDeepZones(asg), DEEP[cov], tag0 + ' deep zones');
        // rush lanes are unique
        const lanes = Object.values(asg).filter(isRusher).map((a) => a.lane);
        assert.equal(new Set(lanes).size, lanes.length, tag0 + ' duplicate lanes ' + lanes.join(','));
        // every side with a rusher has exactly one contain / edge player at most
        for (const side of ['L', 'R']) {
          assert.ok(Object.values(asg).filter((a) => a.type === 'rush' && a.contain && a.lane.endsWith(side)).length <= 1, tag0);
        }
        // zone ids are never duplicated inside one call
        const zones = Object.values(asg).filter((a) => a.type === 'zone').map((a) => a.zone);
        assert.equal(new Set(zones).size, zones.length, tag0 + ' duplicate zones ' + zones.join(','));
        if (MAN.includes(cov)) {
          assert.deepEqual(uncoveredEligibles(asg, an), [], tag0 + ' leaves a receiver uncovered');
          const targets = Object.values(asg).filter((a) => a.type === 'man').map((a) => a.targetId);
          assert.equal(targets.length, 5, tag0 + ' five man assignments');
          assert.equal(new Set(targets).size, 5, tag0 + ' nobody is manned twice');
          for (const t of targets) assert.ok(an.eligibles.some((e) => e.id === t), tag0 + ' target is eligible');
        } else {
          assert.equal(Object.values(asg).filter((a) => a.type === 'man').length, 0, tag0 + ' zone call has no man');
        }
        combos++;
      }
    }
  }
  assert.equal(combos, Object.keys(FIXTURES).length * PACKAGE_IDS.length * COVERAGE_IDS.length);
});

test('custom packages also produce complete, valid calls', () => {
  const packs = [{ dl: 5, lb: 2, db: 4 }, { dl: 2, lb: 4, db: 5 }, { dl: 6, lb: 2, db: 3 }, { dl: 1, lb: 5, db: 5 }, { dl: 3, lb: 0, db: 8 }, { dl: 0, lb: 5, db: 6 }];
  for (const fx of ['gunTripsRight', 'emptyTrips', 'iForm']) {
    for (const pk of packs) {
      for (const cov of COVERAGE_IDS) {
        const { off, defense, asg } = build(fx, pk, cov);
        const tag0 = `${fx}/${JSON.stringify(pk)}/${cov}`;
        assert.equal(defense.players.length, 11, tag0);
        for (const p of defense.players) {
          checkShape(p.assignment, tag0 + '/' + p.id, off.map((o) => o.id));
          assert.ok(p.align.dx >= 0.75, tag0);
        }
        assert.ok(countRushers(asg) >= Math.min(3, 11), tag0 + ' rushers ' + countRushers(asg));
        const lanes = Object.values(asg).filter(isRusher).map((a) => a.lane);
        assert.ok(lanes.every((l) => LANES.includes(l)), tag0);
      }
    }
  }
});

test('man matchups follow alignment: corners on the #1s, nickel on the slot, safety/backer on the TE, backer on the back', () => {
  const { asg } = build('gunTripsRight', 'nickel', 'cover1');
  assert.equal(asg.CB1.targetId, 'X');
  assert.equal(asg.CB2.targetId, 'Z');
  assert.equal(asg.NB.targetId, 'H');
  assert.equal(asg.SS.targetId, 'Y');
  assert.equal(asg.WILL.targetId, 'RB');
  assert.equal(asg.FS.zone, 'deep_third_M');
  assert.equal(asg.MIKE.zone, 'middle_hook'); // low hole
  const base = build('iForm', '43', 'cover1').asg;
  assert.equal(base.CB1.targetId, 'X');
  assert.equal(base.CB2.targetId, 'Z');
  assert.equal(base.SS.targetId, 'Y');
  assert.ok(['FB', 'RB'].includes(base.SAM.targetId) && ['FB', 'RB'].includes(base.WILL.targetId));
  // mirrored formation: the nickel travels with the slot
  const left = build('gunTripsLeft', 'nickel', 'cover1').asg;
  assert.equal(left.NB.targetId, 'H');
  assert.equal(left.CB1.targetId, 'Z'); // corners keep their sides, Z is now on the left
  assert.equal(left.CB2.targetId, 'X');
  // dime versus empty: both slot defenders take the inside receivers
  const dime = build('emptyTrips', 'dime', 'cover1').asg;
  assert.equal(dime.NB.targetId, 'H');
  assert.equal(dime.DB5.targetId, 'RB');
});

test('Cover 1 Robber and Cover 2 Man are distinct from Cover 1', () => {
  const rob = build('gunTripsRight', 'nickel', 'cover1_robber').asg;
  assert.equal(rob.SS.zone, 'robber');
  assert.equal(rob.FS.zone, 'deep_third_M');
  assert.equal(Object.values(rob).filter((a) => a.type === 'man').length, 5);
  const two = build('gunTripsRight', 'nickel', 'cover2_man').asg;
  assert.deepEqual([two.FS.zone, two.SS.zone].sort(), ['deep_half_L', 'deep_half_R']);
  for (const a of Object.values(two)) if (a.type === 'man') assert.equal(a.technique, 'trail');
  for (const a of Object.values(two)) if (a.type === 'man' && a.targetId !== 'RB') assert.equal(a.leverage, 'inside');
});

test('Cover 0 has no deep help; Cover 0 Blitz sends six from the second level and presses', () => {
  for (const pk of PACKAGE_IDS) {
    const c0 = build('gunTripsRight', pk, 'cover0').asg;
    assert.equal(Object.values(c0).filter((a) => a.type === 'zone').length, 0, pk);
    assert.equal(Object.values(c0).filter((a) => a.type === 'spy').length, 1, pk);
    const zb = build('gunTripsRight', pk, 'cover0_blitz');
    const blitzers = zb.defense.players.filter((p) => p.assignment.type === 'blitz');
    assert.ok(blitzers.length >= 1, pk);
    for (const p of blitzers) assert.notEqual(unitOf(p), 'DL', pk + ' blitzers are not linemen');
    assert.equal(Object.values(zb.asg).filter((a) => a.type === 'zone' || a.type === 'spy' || a.type === 'double').length, 0, pk + ' no help');
    for (const a of Object.values(zb.asg)) if (a.type === 'man' && a.targetId !== 'RB') { assert.equal(a.technique, 'press'); assert.equal(a.leverage, 'inside'); }
  }
  // named blitzers are honoured, the rest re-match
  const nb = build('gunTripsRight', 'nickel', 'cover0_blitz', { blitzers: ['NB', 'WILL'] }).asg;
  assert.equal(nb.NB.type, 'blitz');
  assert.equal(nb.WILL.type, 'blitz');
  assert.equal(countRushers(nb), 6);
  assert.deepEqual(Object.values(nb).filter((a) => a.type === 'man').map((a) => a.targetId).sort(), ['H', 'RB', 'X', 'Y', 'Z']);
  // fewer rushers on request: the spare defender spies
  const five = build('gunTripsRight', 'nickel', 'cover0_blitz', { rushers: 5 }).asg;
  assert.equal(countRushers(five), 5);
  assert.equal(Object.values(five).filter((a) => a.type === 'spy').length, 1);
});

test('Cover 2 versus Tampa 2: same shell, the MIKE runs the deep middle >= 6 yd deeper', () => {
  for (const fx of Object.keys(FIXTURES)) {
    for (const pk of PACKAGE_IDS) {
      const c2 = build(fx, pk, 'cover2');
      const t2 = build(fx, pk, 'tampa2');
      assert.equal(c2.asg.MIKE.zone, 'middle_hook', `${fx}/${pk}`);
      assert.equal(t2.asg.MIKE.zone, 'tampa_middle', `${fx}/${pk}`);
      assert.ok(t2.asg.MIKE.landmark.dx - c2.asg.MIKE.landmark.dx >= 6, `${fx}/${pk}`);
      assert.ok(t2.asg.MIKE.landmark.dx >= 18 && t2.asg.MIKE.landmark.dx <= 22);
      assert.ok(c2.asg.MIKE.landmark.dx >= 10 && c2.asg.MIKE.landmark.dx <= 12);
      // everybody else is identical
      const eight = pk === 'dollar' || pk === 'quarter'; // rush three: the eighth dropper robs in Cover 2 ...
      for (const p of c2.defense.players) {
        if (p.id === 'MIKE') continue;
        if (eight && c2.asg[p.id].zone === 'robber') {
          assert.equal(t2.asg[p.id].zone, 'middle_hook', `${fx}/${pk}/${p.id}`); // ... and replaces the MIKE underneath in Tampa 2
          continue;
        }
        assert.deepEqual(t2.asg[p.id], c2.asg[p.id], `${fx}/${pk}/${p.id}`);
      }
      for (const z of ['deep_half_L', 'deep_half_R', 'hard_flat_L', 'hard_flat_R']) {
        assert.equal(Object.values(c2.asg).filter((a) => a.zone === z).length, 1, `${fx}/${pk} ${z}`);
      }
      // corners squat in the flats, safeties own the halves
      assert.ok(/^hard_flat_/.test(c2.asg.CB1.zone) && /^hard_flat_/.test(c2.asg.CB2.zone));
      assert.ok(/^deep_half_/.test(c2.asg.FS.zone) && /^deep_half_/.test(c2.asg.SS.zone));
    }
  }
});

test('Cover 3 family: three deep, with Sky / Buzz / Cloud rotating differently', () => {
  for (const pk of PACKAGE_IDS) {
    for (const cov of ['cover3', 'cover3_buzz', 'cover3_sky', 'cover3_cloud', 'zone_blitz']) {
      const { asg } = build('gunTripsRight', pk, cov);
      const deep = Object.values(asg).filter((a) => a.type === 'zone' && /^deep_third_/.test(a.zone)).map((a) => a.zone).sort();
      assert.deepEqual(deep, ['deep_third_L', 'deep_third_M', 'deep_third_R'], `${pk}/${cov}`);
      assert.equal(asg.FS.zone, 'deep_third_M', `${pk}/${cov}`);
    }
  }
  // 4-3 base Cover 3 is Sky: SS strong curl-flat, SAM strong hook, MIKE weak hook, WILL weak curl-flat (strength R)
  const base = build('gunTripsRight', '43', 'cover3').asg;
  assert.equal(base.SS.zone, 'curl_flat_R');
  assert.equal(base.SAM.zone, 'hook_R');
  assert.equal(base.MIKE.zone, 'hook_L');
  assert.equal(base.WILL.zone, 'curl_flat_L');
  assert.equal(base.CB1.zone, 'deep_third_L');
  assert.equal(base.CB2.zone, 'deep_third_R');
  // nickel: the nickel is the strong curl-flat player, the safety rotates weak
  const nk = build('gunTripsRight', 'nickel', 'cover3').asg;
  assert.equal(nk.NB.zone, 'curl_flat_R');
  assert.equal(nk.SS.zone, 'curl_flat_L');
  assert.deepEqual([nk.MIKE.zone, nk.WILL.zone], ['hook_R', 'hook_L']);
  // sky: safety to the flat; buzz: safety to the hook; cloud: corner in the flat, safety deep third
  const sky = build('gunTripsRight', 'nickel', 'cover3_sky').asg;
  assert.equal(sky.SS.zone, 'flat_R');
  assert.equal(sky.NB.zone, 'hook_curl_R');
  const buzz = build('gunTripsRight', 'nickel', 'cover3_buzz').asg;
  assert.equal(buzz.SS.zone, 'hook_R');
  assert.equal(buzz.NB.zone, 'curl_flat_R');
  const cloud = build('gunTripsRight', 'nickel', 'cover3_cloud').asg;
  assert.equal(cloud.CB2.zone, 'hard_flat_R');
  assert.equal(cloud.SS.zone, 'deep_third_R');
  assert.equal(cloud.CB1.zone, 'deep_third_L');
  // strength flips the rotation
  const flip = build('gunTripsLeft', 'nickel', 'cover3_sky').asg;
  assert.equal(flip.SS.zone, 'flat_L');
  // the role map: in 4-3 a linebacker is the weak curl-flat player, in nickel a DB is the strong one
  assert.equal(build('gun2x2', '43', 'cover3_buzz').asg.SAM.zone, 'curl_flat_R');
});

test('Cover 4 Drop: four deep quarters by landmark; Cover 6: quarter-quarter-half with the half to the weak side', () => {
  for (const pk of PACKAGE_IDS) {
    const c4 = build('gunTripsRight', pk, 'cover4_drop').asg;
    const q = Object.values(c4).filter((a) => a.type === 'zone' && /^deep_quarter_/.test(a.zone)).map((a) => a.zone).sort();
    assert.deepEqual(q, ['deep_quarter_1', 'deep_quarter_2', 'deep_quarter_3', 'deep_quarter_4'], pk);
    assert.equal(c4.CB1.zone, 'deep_quarter_1');
    assert.equal(c4.CB2.zone, 'deep_quarter_4');
    assert.equal(Object.values(c4).filter((a) => a.type === 'match').length, 0, 'spot drop has no match rules');

    for (const [fx, strong, weak] of [['gunTripsRight', 'R', 'L'], ['gunTripsLeft', 'L', 'R']]) {
      const c6 = build(fx, pk, 'cover6').asg;
      const zones = Object.values(c6).filter((a) => a.type === 'zone').map((a) => a.zone);
      assert.ok(zones.includes('deep_half_' + weak), `${pk}/${fx} half to the weak side`);
      assert.ok(!zones.includes('deep_half_' + strong), `${pk}/${fx}`);
      assert.ok(zones.includes('hard_flat_' + weak), `${pk}/${fx} cloud corner under the half`);
      const quarters = strong === 'R' ? ['deep_quarter_3', 'deep_quarter_4'] : ['deep_quarter_1', 'deep_quarter_2'];
      for (const z of quarters) assert.ok(zones.includes(z), `${pk}/${fx} ${z}`);
      assert.equal(zones.filter((z) => /^deep_/.test(z)).length, 3);
      assert.equal(c6.FS.zone, 'deep_half_' + weak);
      assert.ok(quarters.includes(c6.SS.zone));
    }
  }
});

test('Quarters Match: contract match assignments with MOD / MEG and trips checks', () => {
  for (const pk of PACKAGE_IDS) {
    const { asg, defense } = build('gun2x2', pk, 'quarters_match');
    const rules = defense.players.map((p) => p.assignment).filter((a) => a.type === 'match');
    const count = (r) => rules.filter((a) => a.rule === r).length;
    assert.equal(count('q_corner'), 2, pk);
    assert.equal(count('q_safety'), 2, pk);
    assert.equal(count('q_apex'), 2, pk);
    assert.equal(count('q_hook'), 1, pk);
    assert.equal(asg.CB1.rule, 'q_corner');
    assert.equal(asg.CB1.side, 'L');
    assert.equal(asg.CB2.side, 'R');
    assert.equal(asg.CB1.technique, 'MOD');
    assert.equal(asg.MIKE.rule, 'q_hook');
    assert.deepEqual([asg.FS.rule, asg.SS.rule], ['q_safety', 'q_safety']);
    assert.notEqual(asg.FS.side, asg.SS.side);
    for (const a of rules) assert.ok(a.landmark.dx > 5);
    // safeties' landmarks are deep, apexes underneath
    assert.ok(asg.FS.landmark.dx > rules.find((a) => a.rule === 'q_apex').landmark.dx);
  }
  const trips = build('gunTripsRight', 'nickel', 'quarters_match').asg;
  assert.equal(trips.CB1.technique, 'MEG'); // single-receiver side is locked
  assert.equal(trips.CB2.technique, 'MOD');
  assert.equal(trips.CB1.call, 'solo');
  assert.equal(trips.NB.rule, 'q_apex');
  assert.equal(trips.NB.side, 'R');
  const tuned = build('gun2x2', 'nickel', 'quarters_match', { matchParams: { carryDepth: 10, commDelay: 0.4, cornerTechnique: 'MEG' } }).asg;
  assert.equal(tuned.CB1.technique, 'MEG');
  assert.deepEqual(tuned.SS.params, { carryDepth: 10, commDelay: 0.4 });
  assert.equal(matchRuleSpec(tuned.SS).carryDepth, 10);
});

test('matchRuleSpec: thresholds, triggers and pass-offs for the runtime brain', () => {
  assert.deepEqual(MATCH_RULES.slice(0, 4), ['q_corner', 'q_safety', 'q_apex', 'q_hook']);
  for (const rule of MATCH_RULES) {
    const s = matchRuleSpec(rule);
    assert.equal(s.rule, rule);
    assert.equal(s.carryDepth, 8);
    assert.equal(s.commDelay, 0.25);
    assert.ok(s.carryTo >= s.carryDepth);
    assert.ok(s.label && s.key && s.technique && s.baseZone && s.doc.length > 40, rule);
    assert.ok(s.triggers.length >= 3, rule);
    for (const t of s.triggers) {
      assert.ok(MATCH_WHEN.includes(t.when), rule + ' when ' + t.when);
      assert.ok(MATCH_THEN.includes(t.then), rule + ' then ' + t.then);
      assert.ok(typeof t.key === 'string' && t.doc.length > 10);
    }
    assert.ok(Array.isArray(s.passOff) && s.passOff.length >= 1, rule);
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s, rule + ' is plain data');
  }
  const saf = matchRuleSpec('q_safety');
  const by = (when) => saf.triggers.find((t) => t.when === when);
  assert.equal(saf.key, '#2');
  assert.equal(by('vertical').then, 'man');
  assert.equal(by('vertical').depth, 8);
  assert.equal(by('under').then, 'rob');
  assert.equal(by('under').target, '#1');
  assert.equal(by('out').then, 'double');
  assert.equal(by('out').target, '#1');
  const corner = matchRuleSpec('q_corner');
  assert.equal(corner.technique, 'MOD');
  assert.equal(corner.triggers.find((t) => t.when === 'vertical').depth, 8);
  assert.equal(corner.triggers.find((t) => t.when === 'under').then, 'sink');
  const meg = matchRuleSpec('q_corner', { technique: 'MEG' });
  assert.ok(meg.triggers.every((t) => t.then === 'man'));
  const apex = matchRuleSpec('q_apex');
  assert.equal(apex.triggers.find((t) => t.when === 'vertical').then, 'carry');
  assert.equal(apex.triggers.find((t) => t.when === 'vertical').passTo, 'q_safety');
  assert.equal(apex.triggers.find((t) => t.when === 'out' && t.key === '#2').then, 'flat');
  assert.ok(apex.passOff.some((p) => p.to === 'q_safety'));
  // overrides: configurable carry threshold and communication delay, clamped
  const o = matchRuleSpec('q_safety', { carryDepth: 11, commDelay: 0.6, carryTo: 5 });
  assert.equal(o.carryDepth, 11);
  assert.equal(o.commDelay, 0.6);
  assert.equal(o.carryTo, 11);
  assert.equal(o.triggers.find((t) => t.when === 'vertical').depth, 11);
  assert.equal(matchRuleSpec('q_safety', { carryDepth: 999 }).carryDepth, 20);
  assert.equal(matchRuleSpec('nope'), null);
  // fresh object each call
  matchRuleSpec('q_hook').triggers.length = 0;
  assert.ok(matchRuleSpec('q_hook').triggers.length > 0);
});

test('Zone Blitz: five rush including a second-level player, a lineman drops to the weak hook, three deep three under', () => {
  for (const fx of ['gunTripsRight', 'gunTripsLeft', 'gun2x2', 'emptyTrips']) {
    for (const pk of PACKAGE_IDS) {
      const { defense, asg, an } = build(fx, pk, 'zone_blitz');
      const tag = `${fx}/${pk}`;
      const rushers = defense.players.filter((p) => isRusher(p.assignment));
      assert.equal(rushers.length, 5, tag);
      assert.ok(rushers.some((p) => unitOf(p) !== 'DL'), tag + ' unconventional rusher');
      const droppers = defense.players.filter((p) => unitOf(p) === 'DL' && !isRusher(p.assignment));
      assert.equal(droppers.length, 1, tag + ' exactly one lineman drops');
      assert.equal(droppers[0].assignment.zone, 'hook_' + an.weakSide, tag);
      assert.equal(droppers[0].assignment.fromLine, true);
      assert.ok(droppers[0].align.dx <= 1.2, tag + ' he still lines up on the ball');
      assert.equal(Math.sign(droppers[0].align.dy), an.weakSide === 'L' ? 1 : -1, tag + ' away from the pressure');
      const under = Object.values(asg).filter((a) => a.type === 'zone' && !/^deep_/.test(a.zone));
      assert.equal(under.length, 3, tag + ' three under');
      assert.ok(under.some((a) => a.zone === 'middle_hook') && under.some((a) => a.zone === 'curl_flat_' + an.passStrength), tag);
      // at least one second-level rusher comes from the passing strength side or the middle
      assert.ok(defense.players.some((p) => p.assignment.type === 'blitz'), tag);
    }
  }
});

test('three-man lines: the 3-4 adds its JACK as fourth rusher, Dollar / Quarter rush three and drop eight', () => {
  const b34 = build('gunTripsRight', '34', 'cover3');
  assert.equal(b34.asg.JACK.type, 'rush');
  assert.match(b34.asg.JACK.lane, /^edge_/);
  assert.equal(b34.asg.JACK.contain, true);
  assert.ok(b34.defense.players.find((p) => p.id === 'JACK').align.dx <= 1.2);
  for (const pk of ['dollar', 'quarter']) {
    const { asg } = build('gunTripsRight', pk, 'cover2');
    assert.equal(countRushers(asg), 3, pk);
    assert.equal(Object.values(asg).filter((a) => a.type === 'zone').length, 8, pk + ' eight zone droppers');
    assert.ok(Object.values(asg).some((a) => a.zone === 'robber'), pk + ' the extra man robs');
  }
  // an explicit rusher count can add a fourth
  const four = build('gunTripsRight', 'dollar', 'cover3', { rushers: 4 }).asg;
  assert.equal(countRushers(four), 4);
});

test('assignments depend on alignment only: routes are never read and are irrelevant', () => {
  for (const cov of COVERAGE_IDS) {
    const clean = FIXTURES.gunTripsRight();
    const a = buildDefense({ personnel: 'nickel', coverageId: cov }, clean, { losX: 35, ballY: FIELD.CENTER_Y });
    const b = buildDefense({ personnel: 'nickel', coverageId: cov }, poisoned(clean), { losX: 35, ballY: FIELD.CENTER_Y });
    assert.deepEqual(b.players.map((p) => [p.align, p.assignment]), a.players.map((p) => [p.align, p.assignment]), cov);
    const withRoutes = clean.map((p) => Object.assign({}, p, { route: { name: 'go', points: [{ dx: 40, dy: 0, cut: 'speed', speed: 1 }] }, role: 'block' }));
    const c = buildDefense({ personnel: 'nickel', coverageId: cov }, withRoutes, { losX: 35, ballY: FIELD.CENTER_Y });
    assert.deepEqual(c.players.map((p) => [p.align, p.assignment]), a.players.map((p) => [p.align, p.assignment]), cov);
  }
});

test('determinism: the same inputs give byte-identical defenses', () => {
  for (const cov of COVERAGE_IDS) {
    const a = JSON.stringify(buildDefense({ personnel: 'dime', coverageId: cov, disguiseId: 'cover2_shell' }, FIXTURES.bunchRight(), { losX: 50, ballY: FIELD.HASH_L }));
    const b = JSON.stringify(buildDefense({ personnel: 'dime', coverageId: cov, disguiseId: 'cover2_shell' }, FIXTURES.bunchRight(), { losX: 50, ballY: FIELD.HASH_L }));
    assert.equal(a, b, cov);
  }
});

test('buildDefense returns the full contract play.defense object', () => {
  const d = buildDefense({}, FIXTURES.gunTripsRight(), { losX: 35, ballY: FIELD.CENTER_Y });
  assert.equal(d.personnel, 'nickel');
  assert.equal(d.frontId, 'over');
  assert.equal(d.coverageId, 'cover3');
  assert.equal(d.disguiseId, null);
  assert.equal(d.cushion, 7);
  assert.equal(d.cornerLeverage, 'outside');
  assert.equal(d.safetyDepth, 12);
  assert.equal(d.pressLevel, 0);
  assert.deepEqual(d.overrides, {});
  assert.equal(d.players.length, 11);
  for (const p of d.players) {
    for (const k of ['id', 'pos', 'label', 'num', 'name', 'archetype', 'attrs', 'body', 'align', 'assignment']) assert.ok(p[k] !== undefined && p[k] !== null, p.id + '.' + k);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(d)), d, 'serialisable');
  const t = buildDefense({ personnel: '4-3', frontId: 'under', coverageId: 'Tampa 2', disguiseId: 'one_high', cushion: 99, pressLevel: true }, FIXTURES.iForm(), {});
  assert.equal(t.frontId, 'under');
  assert.equal(t.coverageId, 'tampa2');
  assert.equal(t.disguiseId, 'cover1_shell');
  assert.equal(t.cushion, 15);
  assert.equal(t.pressLevel, 1);
  assert.equal(buildDefense({ personnel: '34' }, FIXTURES.iForm(), {}).frontId, 'odd');
  assert.equal(describeDefense(d.players).length, 11);
});

test('applyDefense recomputes align + assignment from the play, and regenerates the roster when personnel changes', () => {
  const play = {
    situation: { losX: 45, ballY: FIELD.HASH_R },
    offense: { players: FIXTURES.gunTripsRight() },
    defense: { personnel: 'nickel', frontId: 'over', coverageId: 'cover3', disguiseId: null, cushion: 7, cornerLeverage: 'outside', safetyDepth: 12, pressLevel: 0, players: [], overrides: {} },
  };
  assert.equal(applyDefense(play), play);
  assert.equal(play.defense.players.length, 11);
  assert.equal(play.defense.players.find((p) => p.id === 'FS').assignment.zone, 'deep_third_M');
  const fsAlign = Object.assign({}, play.defense.players.find((p) => p.id === 'FS').align);
  // edit a player, change the coverage: the player object and its attributes survive, the assignment changes
  const cb1 = play.defense.players.find((p) => p.id === 'CB1');
  cb1.attrs.spd = 91;
  play.defense.coverageId = 'cover2';
  applyDefense(play);
  assert.equal(play.defense.players.find((p) => p.id === 'CB1'), cb1);
  assert.equal(cb1.attrs.spd, 91);
  assert.equal(cb1.assignment.zone, 'hard_flat_L');
  assert.notDeepEqual(play.defense.players.find((p) => p.id === 'FS').align, fsAlign);
  // change personnel: roster is rebuilt around the survivors
  play.defense.personnel = 'dime';
  applyDefense(play);
  assert.equal(play.defense.players.length, 11);
  assert.ok(play.defense.players.some((p) => p.id === 'DB5'));
  assert.ok(!play.defense.players.some((p) => p.id === 'WILL'));
  assert.equal(play.defense.players.find((p) => p.id === 'CB1').attrs.spd, 91);
  // idempotent
  const snap = JSON.stringify(play.defense);
  applyDefense(play);
  assert.equal(JSON.stringify(play.defense), snap);
  // tolerant of sparse plays
  const bare = applyDefense({ offense: { players: [] } });
  assert.equal(bare.defense.players.length, 11);
  assert.equal(applyDefense(null), null);
});

test('overrides win over the coverage, are completed to full assignments, and move the defender', () => {
  const off = FIXTURES.gunTripsRight();
  const sit = { losX: 35, ballY: FIELD.CENTER_Y };
  const base = buildDefense({ personnel: 'nickel', coverageId: 'cover3' }, off, sit);
  const poly = customPolyZone([{ dx: 8, dy: -4 }, { dx: 16, dy: -4 }, { dx: 12, dy: 6 }]);
  const overrides = {
    MIKE: { type: 'spy', targetId: 'QB', depth: 6 },
    NB: { type: 'man', targetId: 'H', technique: 'press', leverage: 'inside', cushion: 1 },
    WILL: { type: 'blitz', lane: 'B_L', delay: 0.4 },
    SS: { type: 'zone', zone: 'deep_half_R' }, // geometry is filled in
    FS: poly,
    CB1: { type: 'double', targetId: 'Z', role: 'over' },
    LE: { type: 'blitz', lane: 'C_R', delay: 0, sim: true, dropTo: { type: 'zone', zone: 'hook_R' } },
    CB2: { type: 'bogus' }, // ignored
    NOBODY: { type: 'spy', targetId: 'QB', depth: 5 }, // ignored
  };
  const d = buildDefense({ personnel: 'nickel', coverageId: 'cover3', overrides }, off, sit);
  const by = (id) => d.players.find((p) => p.id === id);
  assert.deepEqual(by('MIKE').assignment, overrides.MIKE);
  assert.deepEqual(by('NB').assignment, overrides.NB);
  assert.deepEqual(by('WILL').assignment, overrides.WILL);
  assert.equal(by('SS').assignment.zone, 'deep_half_R');
  assert.ok(by('SS').assignment.landmark.dx >= 14 && by('SS').assignment.width > 20);
  assert.deepEqual(by('FS').assignment.poly, poly.poly);
  assert.equal(by('FS').assignment.zone, 'custom');
  assert.deepEqual(by('CB1').assignment, overrides.CB1);
  assert.equal(by('LE').assignment.sim, true);
  assert.equal(by('LE').assignment.dropTo.zone, 'hook_R');
  assert.ok(by('LE').assignment.dropTo.landmark.dx > 5);
  assert.deepEqual(by('CB2').assignment, base.players.find((p) => p.id === 'CB2').assignment);
  for (const p of d.players) assert.equal(validateAssignment(p.assignment), null, p.id);
  // untouched defenders keep the coverage's call
  for (const id of ['DT1', 'DT2', 'RE']) assert.deepEqual(by(id).assignment, base.players.find((p) => p.id === id).assignment);
  // alignment follows the override
  assert.ok(by('NB').align.dx <= 1.5, 'pressed nickel walks up');
  assert.ok(by('SS').align.dx >= 12, 'safety overridden to a deep half backs up');
  assert.ok(by('WILL').align.dx <= 3, 'blitzing backer creeps');
  assert.equal(countRushers(Object.fromEntries(d.players.map((p) => [p.id, p.assignment]))), 4, 'a simulated pressure is not a rusher');
  // the play's overrides object is not mutated and survives a re-apply
  assert.deepEqual(d.overrides.MIKE, overrides.MIKE);
  const play = { situation: sit, offense: { players: off }, defense: d };
  d.coverageId = 'cover2';
  applyDefense(play);
  assert.deepEqual(by('MIKE').assignment, overrides.MIKE);
  assert.equal(by('DT1').assignment.type, 'rush');
  // explicit alignment overrides are honoured and clamped to the field
  d.alignOverrides = { FS: { dx: 20, dy: 3 }, SS: { dx: 500, dy: -500 } };
  applyDefense(play);
  assert.deepEqual(by('FS').align, { dx: 20, dy: 3 });
  assert.ok(35 + by('SS').align.dx < 120 && FIELD.CENTER_Y + by('SS').align.dy > 1);
});

test('hash and field position: every look stays in bounds and deep zones follow the field', () => {
  for (const ballY of ['L', 'R', FIELD.HASH_L, FIELD.HASH_R, 'M']) {
    for (const losX of [11, 60, 108]) {
      for (const cov of COVERAGE_IDS) {
        for (const pk of ['nickel', '43', 'quarter']) {
          const play = { situation: { losX, ballY }, offense: { players: FIXTURES.gun2x2() }, defense: { personnel: pk, coverageId: cov } };
          applyDefense(play);
          const by = ballY === 'L' ? FIELD.HASH_L : ballY === 'R' ? FIELD.HASH_R : ballY === 'M' ? FIELD.CENTER_Y : ballY;
          for (const p of play.defense.players) {
            const x = losX + p.align.dx;
            const y = by + p.align.dy;
            assert.ok(x > losX && x < 120 && y > 1 && y < FIELD.WIDTH - 1, `${cov}/${pk}/${ballY}/${losX}/${p.id} at ${x.toFixed(1)},${y.toFixed(1)}`);
            const a = p.assignment;
            if (a.type === 'zone') {
              assert.ok(by + a.landmark.dy > 0 && by + a.landmark.dy < FIELD.WIDTH, `${cov}/${p.id} landmark in the field`);
              assert.ok(losX + a.landmark.dx <= 120, `${cov}/${p.id} landmark in front of the end line`);
            }
          }
        }
      }
    }
  }
  // the same deep half is the same piece of grass from either hash
  const zl = resolveDefense({ personnel: 'nickel', coverageId: 'cover2' }, FIXTURES.gun2x2(), { losX: 40, ballY: FIELD.HASH_L });
  const zr = resolveDefense({ personnel: 'nickel', coverageId: 'cover2' }, FIXTURES.gun2x2(), { losX: 40, ballY: FIELD.HASH_R });
  const half = (r, z) => Object.values(r.assignments).find((a) => a.zone === z);
  assert.ok(Math.abs((half(zl, 'deep_half_L').landmark.dy + FIELD.HASH_L) - (half(zr, 'deep_half_L').landmark.dy + FIELD.HASH_R)) < 0.02);
  // on a hash the balanced formation's strength (and the Cover 6 quarters side) goes to the wide field
  assert.ok(Object.values(zl.assignments).length === 11);
  const c6 = resolveDefense({ personnel: 'nickel', coverageId: 'cover6' }, FIXTURES.gun2x2(), { losX: 40, ballY: FIELD.HASH_L });
  assert.equal(c6.analysis.passStrength, 'R');
  assert.ok(Object.values(c6.assignments).some((a) => a.zone === 'deep_half_L'), 'half to the boundary');
});

test('zone parameters edit the coverage landmarks', () => {
  const off = FIXTURES.gunTripsRight();
  const sit = { losX: 35, ballY: FIELD.CENTER_Y };
  const a = buildDefense({ coverageId: 'tampa2' }, off, sit);
  const b = buildDefense({ coverageId: 'tampa2', zoneParams: { tampaMiddle: { depth: 22 }, hardFlat: { depth: 7, width: 9 }, deepHalf: { depth: 18 } } }, off, sit);
  const z = (d, id) => d.players.find((p) => p.id === id).assignment;
  assert.equal(z(a, 'MIKE').landmark.dx, 20);
  assert.equal(z(b, 'MIKE').landmark.dx, 22);
  assert.equal(z(b, 'CB1').landmark.dx, 7);
  assert.equal(z(b, 'CB1').width, 9);
  assert.equal(z(b, 'FS').landmark.dx, 18);
  assert.equal(z(a, 'FS').landmark.dx, 16);
});

test('describeAssignment produces short readable strings for every type', () => {
  assert.equal(describeAssignment({ type: 'rush', lane: 'edge_L', delay: 0, move: 'auto', contain: true }), 'Rush edge left (contain)');
  assert.equal(describeAssignment({ type: 'rush', lane: 'B_R', delay: 0.5, move: 'power' }), 'Rush B gap right, power move, delayed 0.5s');
  assert.equal(describeAssignment({ type: 'man', targetId: 'Z', technique: 'press', leverage: 'inside', cushion: 1 }), 'Man on Z (press, inside leverage)');
  assert.equal(describeAssignment({ type: 'man', targetId: 'RB', technique: 'off', leverage: 'head', cushion: 4.5 }), 'Man on RB (off 4.5 yd, head-up)');
  assert.match(describeAssignment({ type: 'zone', zone: 'tampa_middle', landmark: { dx: 20, dy: 0 }, width: 13, depth: 14 }), /^Tampa deep middle @ 20 yd$/);
  assert.match(describeAssignment(customPolyZone([{ dx: 0, dy: 0 }, { dx: 4, dy: 0 }, { dx: 4, dy: 4 }])), /^Custom polygon zone/);
  assert.equal(describeAssignment({ type: 'match', rule: 'q_safety', side: 'L', landmark: { dx: 13, dy: 6 } }), 'Quarters safety left');
  assert.equal(describeAssignment({ type: 'match', rule: 'q_corner', side: 'R', technique: 'MEG', call: 'solo', landmark: { dx: 13, dy: -18 } }), 'Quarters corner right (MEG) [solo]');
  assert.equal(describeAssignment({ type: 'spy', targetId: 'QB', depth: 5 }), 'Spy QB at 5 yd');
  assert.equal(describeAssignment({ type: 'double', targetId: 'X', role: 'over' }), 'Double X (over)');
  assert.equal(describeAssignment({ type: 'blitz', lane: 'A_L', delay: 0 }), 'Blitz A gap left');
  assert.equal(describeAssignment({ type: 'blitz', lane: 'A_L', delay: 0.6 }), 'Delayed blitz A gap left (0.6s)');
  assert.match(describeAssignment({ type: 'blitz', lane: 'C_R', delay: 0, sim: true, dropTo: { type: 'zone', zone: 'hook_R', landmark: { dx: 10, dy: -4 }, width: 9, depth: 9 } }), /^Simulated pressure C gap right, then hook \(r\) @ 10 yd$/);
  assert.equal(describeAssignment(null), 'No assignment');
  assert.equal(describeAssignment({ type: 'x' }), 'Unknown assignment');
});

test('validateAssignment and completeAssignment', () => {
  assert.equal(validateAssignment({ type: 'rush', lane: 'A_L', delay: 0, move: 'auto' }), null);
  assert.match(validateAssignment({ type: 'rush', lane: 'D_L', delay: 0, move: 'auto' }), /lane/);
  assert.match(validateAssignment({ type: 'man', targetId: 'X', technique: 'glue', leverage: 'inside', cushion: 5 }), /technique/);
  assert.match(validateAssignment({ type: 'zone', zone: 'nowhere', landmark: { dx: 1, dy: 1 }, width: 5, depth: 5 }), /zone/);
  assert.match(validateAssignment({ type: 'match', rule: 'q_corner', side: 'M', landmark: { dx: 1, dy: 1 } }), /side/);
  assert.match(validateAssignment({ type: 'double', targetId: 'X', role: 'around' }), /role/);
  assert.match(validateAssignment({ type: 'spy', targetId: 'QB' }), /depth/);
  assert.match(validateAssignment(null), /object/);
  assert.match(validateAssignment({ type: 'teleport' }), /unknown/);
  const ctx = { ballY: FIELD.CENTER_Y, losX: 35, cushion: 6, cornerLeverage: 'outside' };
  assert.deepEqual(completeAssignment({ type: 'rush' }, ctx), { type: 'rush', lane: 'B_R', delay: 0, move: 'auto' });
  assert.deepEqual(completeAssignment({ type: 'man', targetId: 'X' }, ctx), { type: 'man', targetId: 'X', technique: 'off', leverage: 'outside', cushion: 6 });
  assert.equal(completeAssignment({ type: 'man', targetId: 'X', technique: 'press' }, ctx).cushion, 1);
  assert.equal(completeAssignment({ type: 'man' }, ctx), null);
  assert.deepEqual(completeAssignment({ type: 'spy' }, ctx), { type: 'spy', targetId: 'QB', depth: 5 });
  const z = completeAssignment({ type: 'zone', zone: 'hook_L' }, ctx);
  assert.equal(validateAssignment(z), null);
  assert.ok(z.bounds);
  const kept = completeAssignment({ type: 'zone', zone: 'hook_L', landmark: { dx: 14, dy: 6 }, width: 6, depth: 6 }, ctx);
  assert.deepEqual(kept.landmark, { dx: 14, dy: 6 });
  assert.equal(kept.width, 6);
  const custom = completeAssignment({ type: 'zone', landmark: { dx: 9, dy: 2 } }, ctx);
  assert.equal(custom.zone, 'custom');
  assert.equal(validateAssignment(custom), null);
  assert.equal(completeAssignment({ type: 'zone' }, ctx), null);
  const m = completeAssignment({ type: 'match', rule: 'q_safety', side: 'L' }, ctx);
  assert.equal(validateAssignment(m), null);
  assert.ok(m.landmark.dx >= 10 && m.landmark.dy > 0);
  assert.equal(completeAssignment({ type: 'double', targetId: 'X' }, ctx).role, 'over');
  assert.equal(completeAssignment('rush', ctx), null);
  const src = { type: 'blitz', lane: 'A_R', delay: 0 };
  assert.notEqual(completeAssignment(src, ctx), src);
  assert.equal(targetsPlayer({ type: 'man', targetId: 'X' }, 'X'), true);
  assert.equal(targetsPlayer({ type: 'zone', zone: 'hook_L' }, 'X'), false);
});

test('coverage.assign can be called directly with a roster and an analysis', () => {
  const roster = buildRoster('nickel');
  const an = analyseOffense(FIXTURES.gunTripsRight());
  const asg = getCoverage('cover3').assign(roster, an, {});
  assert.equal(Object.keys(asg).length, 11);
  assert.equal(countRushers(asg), 4);
  assert.equal(countDeepZones(asg), 3);
  // the roster itself is not mutated
  assert.ok(roster.every((p) => p.assignment === null));
  assert.equal(getPackage('nickel').slots.length, 11);
  // no analysis at all still yields a full call
  assert.equal(Object.keys(getCoverage('cover2').assign(roster, null, {})).length, 11);
});
