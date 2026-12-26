// Defensive coordinator editor - the pure model: custom jobs are stored as complete, valid assignments that
// survive normalizePlay; the validity checker and the "what did this vacate" warnings; resets; the pick flow.

import test from 'node:test';
import assert from 'node:assert/strict';
import { edit, frozenDefault, frozenPlay, roundTrip, defender } from './helpers.js';
import { COVERAGE_IDS, validateAssignment, isRusher, applyDefense } from '../../src/defense/coverages.js';
import { PACKAGES } from '../../src/defense/personnel.js';
import { FRONTS, LANES } from '../../src/defense/fronts.js';
import { clonePlay } from '../../src/offense/playbuilder.js';
import { movePlayer } from '../../src/ui/editor/edits.js';
import { createStore } from '../../src/ui/store.js';
import { coverageNotes, FRONT_NOTES } from '../../src/ui/features/defense/notes.js';
import { reducePick, pickOutcome, registerDefenseFeature, DEFENSE_PANEL_ID } from '../../src/ui/features/defense/index.js';
import {
  JOBS, defenseInfo, checkDefense, checkSummary, coverageCounts, vacatedBy, pressureChanges, pressureCandidates,
  eligibleTargets, zoneOptions, laneOptions, pickLane, suggestTarget, isCustom, isHandPlaced, jobOf, shellNote,
  rotationNotes, matchRuleNotes, usesMatchRules, zoneFamiliesInUse, zoneParamValue, matchParamValue, defenderSummary,
  setJob, setZone, adjustZone, resetZoneShape, patchAssignment, setSimPressure, addBlitzer, dropRusher, assignTarget,
  resetDefender, resetDefense, hasCustomWork, clearOverride, setZoneParam, setMatchParam, staleZoneOverrides,
  refreshZoneOverrides, sameAssignment,
} from '../../src/ui/features/defense/model.js';

const base = frozenDefault();
const cover1 = frozenDefault({ defense: { coverageId: 'cover1' } });
const cover0 = frozenDefault({ defense: { coverageId: 'cover0' } });
const quarters = frozenDefault({ defense: { coverageId: 'quarters_match' } });
const codes = (play) => checkDefense(play).map((i) => `${i.level}:${i.code}`);

test('every stock call is reported sound (no problems, no warnings) in every package', () => {
  for (const pkg of PACKAGES) {
    for (const cov of COVERAGE_IDS) {
      const play = frozenPlay({ formationId: 'gun_trips_r', personnel: '11', conceptId: 'dagger', defense: { personnel: pkg.id, coverageId: cov } });
      const issues = checkDefense(play).filter((i) => i.level !== 'info');
      assert.deepEqual(issues, [], `${pkg.id} ${cov}`);
      const n = coverageCounts(play);
      assert.equal(n.rushers + n.deep + n.under + n.man + n.spy + n.double, 11, `${pkg.id} ${cov}: all eleven are counted`);
    }
  }
  assert.deepEqual(checkSummary([]), { text: 'Sound', tone: 'good', errors: 0, warnings: 0 });
});

test('plain-English notes exist for every coverage and front', () => {
  for (const id of COVERAGE_IDS) {
    const n = coverageNotes(id);
    assert.ok(n && n.strengths.length >= 2 && n.weaknesses.length >= 2 && n.watch.length > 20, id);
  }
  for (const f of FRONTS) assert.ok(typeof FRONT_NOTES[f.id] === 'string' && FRONT_NOTES[f.id].length > 20, f.id);
  assert.equal(coverageNotes('nope'), null);
});

test('defenseInfo reads a frozen play without touching it and knows the call\'s own assignments', () => {
  const info = defenseInfo(base);
  assert.equal(Object.keys(info.defaults).length, 11);
  for (const p of base.defense.players) assert.ok(sameAssignment(info.defaults[p.id], p.assignment), p.id);
  assert.deepEqual(eligibleTargets(info).map((t) => t.id), ['Z', 'X', 'H', 'Y', 'RB']);
  assert.match(eligibleTargets(info)[2].text, /#2 right \(slot\)/);
  assert.equal(laneOptions().length, LANES.length);
  const zones = zoneOptions();
  assert.equal(zones[zones.length - 1].value, 'custom');
  assert.ok(zones.some((z) => z.value === 'tampa_middle' && z.group === 'Deep zones'));
  assert.ok(JOBS.some((j) => j.id === 'spy') && JOBS[0].id === 'default');
});

test('a man job is stored complete and valid, marks the defender custom, and survives normalizePlay', () => {
  const e = edit(base, (d) => setJob(d, 'MIKE', 'man', { targetId: 'RB' }));
  assert.equal(e.ok, true);
  const a = e.play.defense.overrides.MIKE;
  assert.deepEqual(a, { type: 'man', technique: 'off', cushion: 4.5, leverage: 'inside', targetId: 'RB' });
  assert.equal(validateAssignment(a), null);
  assert.equal(isCustom(e.play, 'MIKE'), true);
  assert.equal(isCustom(base, 'MIKE'), false);
  assert.ok(sameAssignment(defender(e.play, 'MIKE').assignment, a), 'applyDefense put the override on the defender');
  const loaded = roundTrip(e.play);
  assert.deepEqual(loaded.defense.overrides, e.play.defense.overrides);
  assert.deepEqual(defender(loaded, 'MIKE').assignment, defender(e.play, 'MIKE').assignment);
  assert.deepEqual(defender(loaded, 'MIKE').align, defender(e.play, 'MIKE').align);
  const sum = defenderSummary(defenseInfo(e.play), 'MIKE');
  assert.equal(sum.custom, true);
  assert.equal(sum.job, 'man');
  assert.match(sum.call, /Hook/);
  assert.match(sum.now, /Man on RB/);
});

test('with no target given the first uncovered receiver is suggested; unknown targets are refused', () => {
  assert.equal(suggestTarget(defenseInfo(base), 'MIKE'), 'Z');
  const one = edit(base, (d) => setJob(d, 'MIKE', 'man'));
  assert.equal(one.play.defense.overrides.MIKE.targetId, 'Z');
  const two = edit(one.play, (d) => setJob(d, 'WILL', 'man'));
  assert.equal(two.play.defense.overrides.WILL.targetId, 'X', 'Z is taken, X is next');
  const bad = edit(base, (d) => setJob(d, 'MIKE', 'man', { targetId: 'NOBODY' }));
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.play.defense.overrides, {});
  assert.equal(edit(base, (d) => setJob(d, 'GHOST', 'man')).ok, false);
});

test('a job identical to the call is not stored as custom', () => {
  const same = edit(cover1, (d) => setJob(d, 'CB1', 'man', { targetId: 'X' }));
  assert.equal(same.ok, true);
  assert.deepEqual(same.play.defense.overrides, {});
  const zone = edit(base, (d) => setZone(d, 'MIKE', 'hook_R'));
  assert.deepEqual(zone.play.defense.overrides, {});
  const rush = edit(base, (d) => setJob(d, 'LE', 'blitz'));
  assert.deepEqual(rush.play.defense.overrides, {});
  // ... and editing a custom job back to the call's values removes it again
  const custom = edit(cover1, (d) => patchAssignment(d, 'CB1', { cushion: 3 }));
  assert.equal(isCustom(custom.play, 'CB1'), true);
  const back = edit(custom.play, (d) => patchAssignment(d, 'CB1', { cushion: 7 }));
  assert.equal(isCustom(back.play, 'CB1'), false);
  const viaJob = edit(custom.play, (d) => setJob(d, 'CB1', 'default'));
  assert.equal(isCustom(viaJob.play, 'CB1'), false);
});

test('man technique: press pulls the cushion to 1 yd, backing off the line ends press, leverage is stored', () => {
  let p = edit(cover1, (d) => patchAssignment(d, 'CB1', { technique: 'press' })).play;
  assert.deepEqual([p.defense.overrides.CB1.technique, p.defense.overrides.CB1.cushion], ['press', 1]);
  assert.ok(Math.abs(defender(p, 'CB1').align.dx - 1) < 0.01, 'a pressed corner lines up at 1 yd');
  p = edit(p, (d) => patchAssignment(d, 'CB1', { cushion: 6 })).play;
  assert.deepEqual([p.defense.overrides.CB1.technique, p.defense.overrides.CB1.cushion], ['off', 6]);
  p = edit(p, (d) => patchAssignment(d, 'CB1', { leverage: 'inside', cushion: 99 })).play;
  assert.deepEqual([p.defense.overrides.CB1.leverage, p.defense.overrides.CB1.cushion], ['inside', 15]);
  p = edit(p, (d) => patchAssignment(d, 'CB1', { technique: 'trail' })).play;
  assert.equal(p.defense.overrides.CB1.technique, 'trail');
  assert.equal(validateAssignment(p.defense.overrides.CB1), null);
});

test('zone job: standard zone, reshaping (landmark, width, depth) and back to the standard shape', () => {
  let p = edit(base, (d) => setZone(d, 'MIKE', 'robber')).play;
  const std = p.defense.overrides.MIKE;
  assert.equal(std.zone, 'robber');
  assert.equal(std.edited, undefined);
  assert.equal(jobOf(std), 'zone');
  p = edit(p, (d) => adjustZone(d, 'MIKE', { landmarkDx: 14, landmarkDy: 6 })).play;
  let z = p.defense.overrides.MIKE;
  assert.deepEqual(z.landmark, { dx: 14, dy: 6 });
  assert.equal(z.edited, true);
  assert.equal(z.bounds.dx0, std.bounds.dx0 + 5, 'the owned rectangle moves with the landmark');
  assert.equal(z.bounds.dy1 - z.bounds.dy0, std.width);
  p = edit(p, (d) => adjustZone(d, 'MIKE', { width: 20, depth: 12 })).play;
  z = p.defense.overrides.MIKE;
  assert.deepEqual([z.width, z.depth], [20, 12]);
  assert.deepEqual([z.bounds.dy1 - z.bounds.dy0, z.bounds.dx1 - z.bounds.dx0], [20, 12]);
  assert.equal(validateAssignment(z), null);
  assert.deepEqual(roundTrip(p).defense.overrides.MIKE, z, 'the reshaped zone survives a reload');
  p = edit(p, (d) => resetZoneShape(d, 'MIKE')).play;
  assert.ok(sameAssignment(p.defense.overrides.MIKE, std));
  // a deep zone keeps its front edge when its depth changes
  const deep = edit(base, (d) => adjustZone(d, 'FS', { depth: 20 })).play.defense.overrides.FS;
  assert.equal(deep.bounds.dx0, defender(base, 'FS').assignment.bounds.dx0);
  assert.equal(deep.depth, 20);
  // custom area around where he stands
  const c = edit(base, (d) => setZone(d, 'WILL', 'custom')).play.defense.overrides.WILL;
  assert.equal(c.zone, 'custom');
  assert.equal(validateAssignment(c), null);
  assert.equal(edit(base, (d) => setZone(d, 'WILL', 'not_a_zone')).ok, false);
  assert.equal(edit(base, (d) => adjustZone(d, 'LE', { width: 5 })).ok, false, 'a rusher has no zone to reshape');
});

test('rush job: nearest open lane, lane / delay / move edits, simulated pressure on and off', () => {
  const info = defenseInfo(base);
  const taken = base.defense.players.filter((p) => isRusher(p.assignment)).map((p) => p.assignment.lane);
  for (const id of ['NB', 'MIKE', 'WILL', 'SS', 'CB1']) assert.ok(taken.indexOf(pickLane(info, id)) < 0, `${id} gets a lane no rusher has`);
  assert.equal(pickLane(info, 'NB').slice(-1), 'R', 'the nickel on the right comes from the right');
  let p = edit(base, (d) => addBlitzer(d, 'MIKE', 'A_R')).play;
  assert.deepEqual(p.defense.overrides.MIKE, { type: 'blitz', lane: 'A_R', delay: 0 });
  assert.equal(edit(p, (d) => addBlitzer(d, 'MIKE')).ok, false, 'he already rushes');
  p = edit(p, (d) => patchAssignment(d, 'MIKE', { lane: 'B_L', delay: 0.64 })).play;
  assert.deepEqual([p.defense.overrides.MIKE.lane, p.defense.overrides.MIKE.delay], ['B_L', 0.64]);
  p = edit(p, (d) => patchAssignment(d, 'MIKE', { lane: 'Z_Q', delay: 9 })).play;
  assert.deepEqual([p.defense.overrides.MIKE.lane, p.defense.overrides.MIKE.delay], ['B_L', 3]);
  p = edit(p, (d) => setSimPressure(d, 'MIKE', true)).play;
  const sim = p.defense.overrides.MIKE;
  assert.equal(sim.sim, true);
  assert.equal(sim.dropTo.zone, 'hook_R', 'a faked rush drops to his job in the call');
  assert.equal(validateAssignment(sim), null);
  assert.equal(isRusher(sim), false);
  assert.equal(coverageCounts(p).sim, 1);
  p = edit(p, (d) => setSimPressure(d, 'MIKE', false)).play;
  assert.deepEqual(p.defense.overrides.MIKE, { type: 'blitz', lane: 'B_L', delay: 3 });
  // a lineman: rush type, contain on the edge only
  let q = edit(base, (d) => patchAssignment(d, 'RE', { lane: 'C_L', move: 'power' })).play;
  assert.deepEqual(q.defense.overrides.RE, { type: 'rush', lane: 'C_L', delay: 0, move: 'power' });
  q = edit(q, (d) => setSimPressure(d, 'RE', true)).play;
  assert.equal(q.defense.overrides.RE.dropTo.zone, 'middle_hook', 'a lineman who only rushes in the call drops to the middle hook');
  assert.equal(q.defense.overrides.RE.dropTo.fromLine, true);
});

test('spy and double-team jobs', () => {
  let p = edit(base, (d) => setJob(d, 'WILL', 'spy')).play;
  assert.deepEqual(p.defense.overrides.WILL, { type: 'spy', targetId: 'QB', depth: 5 });
  p = edit(p, (d) => patchAssignment(d, 'WILL', { depth: 40 })).play;
  assert.equal(p.defense.overrides.WILL.depth, 15);
  p = edit(p, (d) => assignTarget(d, 'SS', 'Z', 'double')).play;
  assert.deepEqual(p.defense.overrides.SS, { type: 'double', targetId: 'Z', role: 'over' });
  p = edit(p, (d) => patchAssignment(d, 'SS', { role: 'inside' })).play;
  assert.equal(p.defense.overrides.SS.role, 'inside');
  assert.deepEqual(roundTrip(p).defense.overrides, p.defense.overrides);
  const n = coverageCounts(p);
  assert.deepEqual([n.spy, n.double], [1, 1]);
});

test('pattern-match: rule shown in plain English, MOD / MEG for a corner, thresholds for the whole defense', () => {
  assert.equal(usesMatchRules(quarters), true);
  assert.equal(usesMatchRules(base), false);
  const m = matchRuleNotes(defender(quarters, 'SS').assignment);
  assert.match(m.label, /safety/i);
  assert.ok(m.lines.length >= 5 && m.lines.every((l) => l.length > 15));
  assert.match(m.thresholds, /Carry depth 8 yd/);
  assert.equal(matchRuleNotes(defender(base, 'MIKE').assignment), null);
  let p = edit(quarters, (d) => patchAssignment(d, 'CB2', { technique: 'MEG' })).play;
  assert.equal(p.defense.overrides.CB2.technique, 'MEG');
  assert.equal(validateAssignment(p.defense.overrides.CB2), null);
  p = edit(quarters, (d) => setMatchParam(d, 'carryDepth', 12) && setMatchParam(d, 'cornerTechnique', 'MEG')).play;
  assert.deepEqual(p.defense.matchParams, { carryDepth: 12, cornerTechnique: 'MEG' });
  assert.equal(matchParamValue(p, 'carryDepth'), 12);
  assert.equal(matchParamValue(p, 'carryTo'), 12);
  assert.equal(defender(p, 'SS').assignment.params.carryDepth, 12, 'the threshold reaches the assignment the engine reads');
  assert.equal(defender(p, 'CB2').assignment.technique, 'MEG');
  assert.match(matchRuleNotes(defender(p, 'SS').assignment).thresholds, /Carry depth 12 yd/);
  assert.deepEqual(roundTrip(p).defense.matchParams, p.defense.matchParams);
  p = edit(p, (d) => setMatchParam(d, 'carryDepth', 8) && setMatchParam(d, 'cornerTechnique', 'MOD')).play;
  assert.equal(p.defense.matchParams, undefined, 'defaults are not stored');
  assert.equal(edit(quarters, (d) => setMatchParam(d, 'nonsense', 3)).ok, false);
});

test('zone drops for the whole defense (zoneParams)', () => {
  const fams = zoneFamiliesInUse(base).map((f) => f.family);
  assert.deepEqual(fams, ['curlFlat', 'hook', 'deepThird']);
  assert.equal(zoneParamValue(base, 'hook', 'depth'), 10);
  let p = edit(base, (d) => setZoneParam(d, 'hook', 'depth', 13)).play;
  assert.deepEqual(p.defense.zoneParams, { hook: { depth: 13 } });
  assert.equal(zoneParamValue(p, 'hook', 'depth'), 13);
  assert.equal(defender(p, 'MIKE').assignment.landmark.dx, 13);
  assert.deepEqual(roundTrip(p).defense.zoneParams, p.defense.zoneParams);
  p = edit(p, (d) => setZoneParam(d, 'hook', 'depth', 10)).play;
  assert.equal(p.defense.zoneParams, undefined);
  assert.equal(edit(base, (d) => setZoneParam(d, 'nope', 'depth', 3)).ok, false);
});

test('"left open" warning: what a custom job vacates, and when a replacement cancels it', () => {
  let p = edit(base, (d) => addBlitzer(d, 'MIKE')).play;
  let v = vacatedBy(defenseInfo(p), 'MIKE');
  assert.equal(v.kind, 'zone');
  assert.equal(v.zone, 'hook_R');
  assert.equal(v.deep, false);
  assert.match(v.text, /Hook \(R\) is left empty/);
  assert.equal(vacatedBy(defenseInfo(p), 'WILL'), null, 'an untouched defender vacates nothing');
  // someone else takes the hook: no longer vacated (but now HIS zone is)
  p = edit(p, (d) => setZone(d, 'SS', 'hook_R')).play;
  assert.equal(vacatedBy(defenseInfo(p), 'MIKE'), null);
  assert.equal(vacatedBy(defenseInfo(p), 'SS').zone, 'curl_flat_L');
  // a hand-made area over the landmark also counts as a replacement
  let q = edit(base, (d) => addBlitzer(d, 'MIKE')).play;
  q = edit(q, (d) => setZone(d, 'WILL', 'custom') && adjustZone(d, 'WILL', { landmarkDx: 10, landmarkDy: -4.5, width: 12, depth: 10 })).play;
  assert.equal(vacatedBy(defenseInfo(q), 'MIKE'), null);
  // deep zone, man, rush, spy
  const deep = vacatedBy(defenseInfo(edit(base, (d) => setJob(d, 'CB1', 'man', { targetId: 'X' })).play), 'CB1');
  assert.deepEqual([deep.kind, deep.deep, deep.zone], ['zone', true, 'deep_third_L']);
  const man = vacatedBy(defenseInfo(edit(cover1, (d) => setZone(d, 'CB1', 'flat_L')).play), 'CB1');
  assert.deepEqual([man.kind, man.targetId], ['man', 'X']);
  assert.match(man.text, /X is left with no man defender/);
  const rush = vacatedBy(defenseInfo(edit(base, (d) => dropRusher(d, 'LE')).play), 'LE');
  assert.equal(rush.kind, 'rush');
  assert.match(rush.text, /one fewer rusher/);
  // reshaping his own zone or changing technique on the same man vacates nothing
  assert.equal(vacatedBy(defenseInfo(edit(base, (d) => adjustZone(d, 'MIKE', { landmarkDx: 12 })).play), 'MIKE'), null);
  assert.equal(vacatedBy(defenseInfo(edit(cover1, (d) => patchAssignment(d, 'CB1', { technique: 'press' })).play), 'CB1'), null);
});

test('blitz builder: candidates, added rusher, dropped lineman and the list of pressure changes', () => {
  const cand = pressureCandidates(defenseInfo(base));
  assert.deepEqual(cand.canDrop.map((c) => c.id), ['LE', 'DT1', 'DT2', 'RE']);
  assert.equal(cand.canBlitz.length, 7);
  assert.match(cand.canBlitz.find((c) => c.id === 'NB').text, /NB - Curl-flat/);
  assert.deepEqual(pressureChanges(defenseInfo(base)), []);
  let p = edit(base, (d) => addBlitzer(d, 'NB')).play;
  p = edit(p, (d) => dropRusher(d, 'LE')).play;
  assert.equal(p.defense.overrides.LE.zone, 'hook_R');
  assert.equal(p.defense.overrides.LE.fromLine, true);
  assert.equal(edit(p, (d) => dropRusher(d, 'LE')).ok, false, 'he is already out of the rush');
  const ch = pressureChanges(defenseInfo(p));
  assert.deepEqual(ch.map((c) => [c.id, c.kind]), [['LE', 'dropped'], ['NB', 'added']]);
  assert.match(ch[1].vacated, /Curl-flat \(R\) is left empty/);
  assert.match(ch[0].vacated, /one fewer rusher/);
  assert.equal(coverageCounts(p).rushers, 4);
  const droppedTo = edit(base, (d) => dropRusher(d, 'RE', 'flat_L')).play;
  assert.equal(droppedTo.defense.overrides.RE.zone, 'flat_L');
});

test('coverage check: uncovered eligible, two defenders on one man, vacated deep zone - in plain English', () => {
  // vacated deep zone
  let p = edit(base, (d) => setJob(d, 'CB1', 'man', { targetId: 'X' })).play;
  let issues = checkDefense(p);
  assert.equal(issues[0].level, 'error');
  assert.equal(issues[0].code, 'deep_vacated');
  assert.match(issues[0].text, /Deep third \(L\)/);
  assert.match(issues[0].text, /no one over the top/);
  assert.deepEqual(issues[0].ids, ['CB1']);
  assert.equal(checkSummary(issues).tone, 'bad');
  // ... fixed by putting a safety there
  p = edit(p, (d) => setZone(d, 'SS', 'deep_third_L')).play;
  assert.ok(codes(p).indexOf('error:deep_vacated') < 0);
  // uncovered eligible in a man call
  p = edit(cover1, (d) => setZone(d, 'CB1', 'flat_L')).play;
  issues = checkDefense(p).filter((i) => i.code === 'uncovered');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].level, 'warn');
  assert.match(issues[0].text, /^X \(#1 left \(wide\)\) has no man defender/);
  // ... an error when nobody plays zone behind it at all
  p = edit(cover0, (d) => addBlitzer(d, defender(cover0, 'CB1').id)).play;
  issues = checkDefense(p).filter((i) => i.code === 'uncovered');
  assert.deepEqual(issues.map((i) => [i.level, i.ids[0]]), [['error', 'X']]);
  assert.match(issues[0].text, /X .* is uncovered/);
  // two defenders in plain man on one receiver
  p = edit(cover1, (d) => setJob(d, 'MIKE', 'man', { targetId: 'X' })).play;
  issues = checkDefense(p).filter((i) => i.code === 'double_man');
  assert.equal(issues.length, 1);
  assert.match(issues[0].text, /MIKE and CB1|CB1 and MIKE/);
  assert.match(issues[0].text, /both in plain man coverage on X/);
  // ... a double-team on the same receiver is fine
  p = edit(cover1, (d) => setJob(d, 'MIKE', 'double', { targetId: 'X' })).play;
  assert.equal(checkDefense(p).filter((i) => i.code === 'double_man').length, 0);
});

test('coverage check: empty underneath zone, shared zone, shared lane, thin rush, bad target, stale override', () => {
  assert.ok(codes(edit(base, (d) => addBlitzer(d, 'MIKE')).play).indexOf('warn:zone_vacated') >= 0);
  assert.ok(codes(edit(base, (d) => setZone(d, 'MIKE', 'hook_L')).play).indexOf('warn:zone_shared') >= 0);
  const lane = defender(base, 'DT1').assignment.lane;
  const shared = checkDefense(edit(base, (d) => addBlitzer(d, 'MIKE', lane)).play).find((i) => i.code === 'lane_shared');
  assert.match(shared.text, /same lane/);
  assert.deepEqual(shared.ids.slice().sort(), ['DT1', 'MIKE']);
  const thin = edit(base, (d) => dropRusher(d, 'LE') && dropRusher(d, 'RE')).play;
  assert.match(checkDefense(thin).find((i) => i.code === 'few_rushers').text, /Only 2 defenders rush/);
  const allOut = edit(base, (d) => ['MIKE', 'WILL', 'NB'].every((id) => addBlitzer(d, id))).play;
  assert.ok(codes(allOut).indexOf('info:all_out') >= 0);
  // targets that cannot be covered (written by hand / left over after an offense change)
  const ghost = edit(base, (d) => { d.defense.overrides.MIKE = { type: 'man', targetId: 'TE9', technique: 'off', leverage: 'inside', cushion: 5 }; return true; }).play;
  const g = checkDefense(ghost).find((i) => i.code === 'bad_target');
  assert.equal(g.level, 'error');
  assert.match(g.text, /not on the field/);
  const lineman = edit(base, (d) => setJob(d, 'MIKE', 'man', { targetId: 'LT' })).play;
  assert.match(checkDefense(lineman).find((i) => i.code === 'bad_target').text, /not an eligible receiver/);
  const stale = edit(base, (d) => { d.defense.overrides.SAM = { type: 'spy', targetId: 'QB', depth: 5 }; return true; }).play;
  assert.match(checkDefense(stale).find((i) => i.code === 'stale_override').text, /SAM/);
  // no deep defender left at all
  const noDeep = edit(base, (d) => ['CB1', 'CB2', 'FS'].every((id) => setZone(d, id, 'middle_hook'))).play;
  assert.equal(checkDefense(noDeep).filter((i) => i.code === 'deep_vacated').length, 3);
  const sum = checkSummary(checkDefense(noDeep));
  assert.equal(sum.errors, 3);
  assert.match(sum.text, /3 problems/);
});

test('reset defender removes his job and his hand-placed spot; reset defense removes everything custom', () => {
  let p = edit(base, (d) => setJob(d, 'MIKE', 'spy') && !!movePlayer(d, 'MIKE', 7, 2) && addBlitzer(d, 'NB') && !!movePlayer(d, 'FS', 20, 0)).play;
  assert.equal(isHandPlaced(p, 'MIKE'), true);
  assert.deepEqual(defender(p, 'MIKE').align, { dx: 7, dy: 2 });
  assert.equal(hasCustomWork(p), true);
  const one = edit(p, (d) => resetDefender(d, 'MIKE'));
  assert.equal(one.ok, true);
  assert.deepEqual(Object.keys(one.play.defense.overrides), ['NB']);
  assert.deepEqual(Object.keys(one.play.defense.alignOverrides), ['FS']);
  assert.deepEqual(defender(one.play, 'MIKE').assignment, defender(base, 'MIKE').assignment);
  assert.deepEqual(defender(one.play, 'MIKE').align, defender(base, 'MIKE').align);
  assert.equal(edit(one.play, (d) => resetDefender(d, 'MIKE')).ok, false, 'nothing left to reset');
  assert.equal(edit(one.play, (d) => clearOverride(d, 'MIKE')).ok, false);
  p = edit(p, (d) => { d.defense.cushion = 3; d.defense.disguiseId = 'cover2_shell'; return setZoneParam(d, 'hook', 'depth', 14); }).play;
  const soft = edit(p, (d) => resetDefense(d)).play;
  assert.deepEqual(soft.defense.overrides, {});
  assert.equal(soft.defense.alignOverrides, undefined);
  assert.equal(soft.defense.cushion, 3, 'technique is kept by the soft reset');
  const hard = edit(p, (d) => resetDefense(d, { technique: true })).play;
  assert.equal(hasCustomWork(hard), false);
  assert.deepEqual(hard.defense.players.map((x) => [x.id, x.align, x.assignment]), base.defense.players.map((x) => [x.id, x.align, x.assignment]), 'back to the plain call');
  assert.deepEqual(codes(hard), []);
});

test('unreshaped standard zones follow the ball spot and zone sizes; reshaped ones stay where the user put them', () => {
  let p = edit(base, (d) => setZone(d, 'MIKE', 'robber') && setZone(d, 'WILL', 'flat_L') && adjustZone(d, 'WILL', { landmarkDx: 8 })).play;
  assert.deepEqual(staleZoneOverrides(p), []);
  const moved = edit(p, (d) => { d.situation.ballY = 23.583; return true; }).play; // ball to the right hash
  assert.deepEqual(staleZoneOverrides(moved), ['MIKE']);
  const fixed = edit(moved, (d) => refreshZoneOverrides(d));
  assert.equal(fixed.ok, true);
  assert.deepEqual(staleZoneOverrides(fixed.play), []);
  assert.notDeepEqual(fixed.play.defense.overrides.MIKE.landmark, p.defense.overrides.MIKE.landmark);
  assert.deepEqual(fixed.play.defense.overrides.WILL, p.defense.overrides.WILL, 'the reshaped zone was left alone');
  assert.equal(edit(fixed.play, (d) => refreshZoneOverrides(d)).ok, false);
  const sized = edit(p, (d) => setZoneParam(d, 'robber', 'depth', 12)).play;
  assert.deepEqual(staleZoneOverrides(sized), ['MIKE']);
});

test('disguise and rotation notes describe the real picture', () => {
  assert.match(shellNote(base), /No disguise/);
  const dg = edit(base, (d) => { d.defense.disguiseId = 'cover2_shell'; return true; }).play;
  assert.match(shellNote(dg), /sees two deep safeties; the real call is Cover 3 \(one deep safety\)/);
  const rot = rotationNotes(dg, 4);
  assert.ok(rot.length >= 1 && rot.length <= 4);
  assert.ok(rot.some((r) => r.id === 'SS' && /from 12 yd deep to 10 yd/.test(r.text) && /Curl-flat/.test(r.text)), 'the strong safety leaves the two-high shell for his curl-flat');
  assert.deepEqual(rotationNotes(base, 4).filter((r) => r.id === 'SS' && /from 12 yd/.test(r.text)), [], 'without the disguise he is not shown deep');
  for (let i = 1; i < rot.length; i++) assert.ok(rot[i - 1].yards >= rot[i].yards);
});

test('picking a receiver on the field: reducer and outcome rules', () => {
  const s0 = { play: base, mode: 'design', selection: { playerId: 'MIKE' } };
  const s1 = reducePick(s0, { pick: { defId: 'MIKE', kind: 'man' } });
  assert.deepEqual(s1.defense, { pick: { defId: 'MIKE', kind: 'man' } });
  assert.equal(reducePick(s1, { pick: { defId: 'MIKE', kind: 'man' } }), s1, 'no change, same state object');
  assert.equal(reducePick(s0, { pick: null }), s0);
  assert.equal(reducePick(s1, { pick: null }).defense.pick, null);
  assert.equal(reducePick(s0, { pick: { defId: 'SS', kind: 'weird' } }).defense.pick.kind, 'man');
  assert.deepEqual(pickOutcome(s0, 'X'), { type: 'none' });
  assert.deepEqual(pickOutcome(s1, 'MIKE'), { type: 'none' });
  assert.deepEqual(pickOutcome(s1, null), { type: 'keep' });
  assert.deepEqual(pickOutcome(s1, 'X'), { type: 'assign', defId: 'MIKE', offId: 'X', kind: 'man' });
  assert.deepEqual(pickOutcome(s1, 'WILL'), { type: 'cancel' });
  assert.equal(pickOutcome(s1, 'LT').type, 'reject');
  assert.match(pickOutcome(s1, 'QB').reason, /Spy/);
  assert.deepEqual(pickOutcome({ ...s1, mode: 'replay' }, 'X'), { type: 'cancel' });
  assert.deepEqual(pickOutcome(reducePick(s0, { pick: { defId: 'GONE', kind: 'man' } }), 'X'), { type: 'cancel' });
});

test('the feature on a real store: tapping (selecting) a receiver while picking assigns him and re-selects the defender', () => {
  const store = createStore();
  const panels = [];
  const overlays = [];
  const toasts = [];
  registerDefenseFeature({
    store, actions: store.actions, dispatch: store.dispatch, getState: store.getState, subscribe: store.subscribe,
    registerReducer: store.registerReducer, registerPanel: (p) => panels.push(p), registerOverlay: (o) => overlays.push(o),
    toast: (m) => toasts.push(m), renderer: () => null, layout: () => null, onReady: () => {},
  });
  assert.deepEqual(panels.map((p) => [p.id, p.region, p.mobileTab]), [[DEFENSE_PANEL_ID, 'right', 'defense']]);
  assert.deepEqual(overlays.map((o) => o.id), ['defense-focus', 'defense-pick']);
  const { dispatch, getState, actions } = store;
  dispatch(actions.select('MIKE'));
  dispatch({ type: 'defense/setPick', pick: { defId: 'MIKE', kind: 'man' } });
  dispatch(actions.select(null)); // tapped the grass: keep waiting, keep the defender selected
  assert.equal(getState().selection.playerId, 'MIKE');
  assert.ok(getState().defense.pick);
  dispatch(actions.select('LT')); // not a receiver
  assert.equal(getState().selection.playerId, 'MIKE');
  assert.ok(getState().defense.pick);
  assert.equal(toasts.length, 1);
  dispatch(actions.select('H'));
  assert.equal(getState().defense.pick, null);
  assert.equal(getState().selection.playerId, 'MIKE');
  assert.equal(getState().play.defense.overrides.MIKE.targetId, 'H');
  assert.equal(getState().play.defense.players.find((p) => p.id === 'MIKE').assignment.targetId, 'H');
  assert.equal(getState().history.undo.length, 1, 'the pick is one undo step');
  dispatch(actions.undo());
  assert.deepEqual(getState().play.defense.overrides, {});
  // choosing another defender cancels the pick; so does starting a replay
  dispatch({ type: 'defense/setPick', pick: { defId: 'MIKE', kind: 'double' } });
  dispatch(actions.select('FS'));
  assert.equal(getState().defense.pick, null);
  assert.equal(getState().selection.playerId, 'FS');
  dispatch({ type: 'defense/setPick', pick: { defId: 'FS', kind: 'double' } });
  dispatch(actions.runSim({ autoplay: false }));
  assert.equal(getState().defense.pick, null);
  // a standard zone given by hand follows the ball when the situation changes (no extra undo step)
  dispatch(actions.setMode('design'));
  dispatch(actions.updatePlay((d) => setZone(d, 'MIKE', 'robber')));
  const before = getState().play.defense.overrides.MIKE.landmark;
  const undoDepth = getState().history.undo.length;
  dispatch(actions.setSituation({ ballY: 'L' }));
  assert.notDeepEqual(getState().play.defense.overrides.MIKE.landmark, before);
  assert.deepEqual(staleZoneOverrides(getState().play), []);
  assert.equal(getState().history.undo.length, undoDepth + 1);
});

test('drag-to-align and the editor write the same alignOverrides, and custom jobs line up for the job', () => {
  const dragged = edit(base, (d) => !!movePlayer(d, 'SS', 9, 4));
  assert.deepEqual(dragged.play.defense.alignOverrides, { SS: { dx: 9, dy: 4 } });
  // a custom job on top keeps the hand-placed spot ...
  const both = edit(dragged.play, (d) => setJob(d, 'SS', 'man', { targetId: 'Y' })).play;
  assert.deepEqual(defender(both, 'SS').align, { dx: 9, dy: 4 });
  assert.deepEqual(roundTrip(both).defense.alignOverrides, { SS: { dx: 9, dy: 4 } });
  // ... and without one the defender lines up for his new job (over his man)
  const jobOnly = edit(base, (d) => setJob(d, 'SS', 'man', { targetId: 'Y' })).play;
  const y = jobOnly.offense.players.find((p) => p.id === 'Y');
  assert.ok(Math.abs(defender(jobOnly, 'SS').align.dy - y.align.dy) < 1.5, 'he moved over Y');
  // changing the personnel package drops jobs that belonged to the old one (store.mutateDefense)
  const store = createStore({ play: clonePlay(both) });
  store.dispatch(store.actions.setDefense({ personnel: 'dime' }));
  assert.deepEqual(store.getState().play.defense.overrides, {});
  const again = clonePlay(both);
  applyDefense(again);
  assert.deepEqual(again.defense.players, clonePlay(both).defense.players, 'applyDefense is stable on an edited play');
});
