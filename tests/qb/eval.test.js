// qbEval: the quarterback's evaluation of one target - trajectory, catch point, separation now and at arrival,
// throwing lane in space and time, risk, completion estimate, value on this down, and the window verdict.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultPlay, quiet, stage, restage, standardPicture, laneSpot, withProgression, withSituation, withQb, withAttrs, withParams,
} from './helpers.js';
import {
  evaluateTarget, evaluateAllTargets, evaluateAll, laneObstruction, updateVision, windowThresholds, leadPoint,
  LANE_HALF_WIDTH, OPEN_WINDOW_YD,
} from '../../src/sim/qbEval.js';

const BASE = quiet(withProgression(defaultPlay(), ['Z', 'X', ['RB', 'checkdown']]));
const BREAKDOWN = ['sep', 'projSep', 'laneBlocked', 'laneBlockerId', 'intRisk', 'deflectRisk', 'compProb', 'expYards', 'sticks',
  'flightTime', 'throwType', 'catchX', 'catchY', 'reasons', 'score', 'windowOpen', 'aimX', 'aimY', 'dist', 'sigma'];

function evalOf(w, id, opts) {
  return evaluateTarget(w, w.byId[id], { reasons: [] }, opts);
}

test('evaluateTarget returns the full, finite, explainable breakdown for an open receiver', () => {
  const w = stage(BASE, standardPicture());
  const e = evalOf(w, 'Z');
  for (const k of BREAKDOWN) assert.ok(k in e, `breakdown field ${k}`);
  for (const k of ['sep', 'projSep', 'intRisk', 'deflectRisk', 'compProb', 'expYards', 'sticks', 'flightTime', 'catchX', 'catchY', 'score', 'dist', 'sigma']) {
    assert.ok(Number.isFinite(e[k]), `${k} is finite (${e[k]})`);
  }
  assert.ok(Array.isArray(e.reasons));
  assert.equal(e.laneBlocked, false);
  assert.equal(e.laneBlockerId, null);
  assert.ok(Math.abs(e.sep - 5) < 0.3, `current separation is the 5 yd to CB2 (${e.sep})`);
  assert.equal(w.players[e.nearestDefenderIdx].id, 'CB2');
  assert.ok(e.projSep < e.sep, 'the defender closes while the ball is in the air: projected separation is smaller');
  assert.ok(e.projSep > 1, `but a window is left at arrival (${e.projSep})`);
  assert.equal(e.windowOpen, true);
  assert.deepEqual(e.reasons, []);
  assert.ok(e.compProb > 0.6 && e.compProb <= 0.97);
  assert.ok(e.intRisk >= 0 && e.intRisk < 0.08);
  // the catch point of a standing receiver is where he stands; the throw is the straight line to him
  const z = w.players[w.byId.Z];
  const qb = w.players[w.qb.idx];
  assert.ok(Math.hypot(e.catchX - z.x, e.catchY - z.y) < 0.2);
  assert.ok(Math.abs(e.dist - Math.hypot(z.x - qb.x, z.y - qb.y)) < 1);
  assert.ok(e.flightTime > 0.5 && e.flightTime < 1.1, `a ~19 yd bullet flies 0.5-1.1 s (${e.flightTime})`);
  assert.ok(Math.abs(e.airYards - 10) < 0.5 && e.expYards >= e.airYards, 'air yards + YAC potential');
});

test('integrity rule 4: a linebacker in the throwing lane closes the window of a receiver with 5 yd of separation', () => {
  const w = stage(BASE, standardPicture());
  const open = evalOf(w, 'Z');
  restage(w, standardPicture({ MIKE: laneSpot(w, 2) }));
  const lane = evalOf(w, 'Z');
  assert.ok(Math.abs(lane.sep - 5) < 0.3, 'the receiver is exactly as open as before');
  assert.equal(lane.laneBlocked, true);
  assert.equal(lane.laneBlockerId, 'MIKE');
  assert.equal(w.players[lane.laneDefenderIdx].id, 'MIKE');
  assert.equal(lane.windowOpen, false);
  assert.ok(lane.reasons.includes('lane_blocked'));
  assert.ok(lane.intRisk > open.intRisk + 0.2, `interception risk jumps (${open.intRisk} -> ${lane.intRisk})`);
  assert.ok(lane.deflectRisk > 0.4, `deflection risk (${lane.deflectRisk})`);
  assert.ok(lane.compProb < 0.5 * open.compProb);
  assert.ok(lane.score < open.score - 0.5);
  assert.ok(lane.windowScore < open.windowScore);
  // off the line by 6 yd he is no longer in it
  const spot = laneSpot(w, 2);
  restage(w, standardPicture({ MIKE: [spot[0], spot[1] + 6] }));
  const off = evalOf(w, 'Z');
  assert.equal(off.laneBlocked, false);
  assert.equal(off.windowOpen, true);
});

test('lane obstruction is tested in space AND time: reach height, lateral slide, hang time', () => {
  const w = stage(BASE, standardPicture());
  const qb = w.players[w.qb.idx];
  const z = w.players[w.byId.Z];
  const spot = laneSpot(w, 2);
  restage(w, standardPicture({ MIKE: spot }));
  const flat = laneObstruction(w, qb.x, qb.y, z.x, z.y, null, {});
  assert.equal(flat.blocked, true);
  assert.equal(w.players[flat.blockerIdx].id, 'MIKE');
  assert.ok(flat.clearance < 0.3 && flat.t > 0.3 && flat.t < 0.75, 'he stands on the line, about half way');
  assert.ok(flat.height <= flat.reachZ + 0.05, 'the ball passes inside his vertical reach');
  // legacy call shape (out as the 6th argument) gives the same verdict
  assert.equal(laneObstruction(w, qb.x, qb.y, z.x, z.y, {}).blocked, true);
  // a ball with enough air under it clears him (the arc is over his jump)
  const lob = laneObstruction(w, qb.x, qb.y, z.x, z.y, { time: 2.0 }, {});
  assert.equal(lob.blocked, false, 'a 2 s rainbow passes over the linebacker');
  // a defender a step off the line can still slide into a slow ball but not into a fast one
  // (he has to start from a standstill: acceleration-limited, see qbEval LANE_ACCEL)
  restage(w, standardPicture({ MIKE: [spot[0], spot[1] + LANE_HALF_WIDTH + 0.7] }));
  const fast = laneObstruction(w, qb.x, qb.y, z.x, z.y, { time: 0.6 }, {});
  const slow = laneObstruction(w, qb.x, qb.y, z.x, z.y, { time: 1.1 }, {});
  assert.equal(fast.blocked, false, 'the bullet is past him before he can slide 0.7 yd');
  assert.equal(slow.blocked, true, 'the slower ball gives him the time');
  assert.ok(slow.margin < fast.margin);
  // a short defender cannot reach what a tall one can: some arc clears the short one but not the tall one
  restage(w, standardPicture({ MIKE: spot }));
  const mike = w.players[w.byId.MIKE];
  const tallBody = mike.body;
  const shortBody = Object.assign({}, mike.body, { heightIn: 62, armIn: 26 });
  let split = 0;
  for (let t = 1.2; t <= 2.0 && !split; t += 0.05) {
    mike.body = tallBody;
    const tall = laneObstruction(w, qb.x, qb.y, z.x, z.y, { time: t }, {});
    mike.body = shortBody;
    const short = laneObstruction(w, qb.x, qb.y, z.x, z.y, { time: t }, {});
    assert.ok(!(short.blocked && !tall.blocked), 'a shorter defender never blocks what a taller one cannot');
    if (tall.blocked && !short.blocked) split = t;
  }
  assert.ok(split > 0, 'height + arm length decide the vertical reach (there is an arc only the tall linebacker gets a hand on)');
});

test('a touch pass may clear an underneath defender, at the cost of flight time', () => {
  // A deeper throw with the linebacker close to the passer: there is room to drop the ball over him.
  const pic = (extra) => ({ keep: [], place: Object.assign({ Z: [18, -4], CB2: [18, -19], X: [9, 12], CB1: [9, 13], RB: [-3, 6], SS: [-3, 6.5], H: [1, 20], NB: [1, 20.5], Y: [30, 15], FS: [30, 15.5] }, extra || {}) });
  const w = stage(BASE, pic());
  const clean = evalOf(w, 'Z');
  assert.equal(clean.throwType, 'bullet');
  restage(w, pic({ MIKE: laneSpot(w, 1, [18, -4]) }));
  const over = evalOf(w, 'Z');
  assert.equal(over.bulletLaneBlocked, true, 'the bullet is blocked');
  assert.equal(over.laneBlockerId, 'MIKE', 'and the breakdown names who blocks it');
  if (over.throwType === 'touch') {
    assert.equal(over.laneBlocked, false, 'the touch pass clears him');
    assert.ok(over.reasons.includes('touch_over_lane'));
    assert.ok(over.flightTime > clean.flightTime + 0.05, `it hangs longer (${clean.flightTime} -> ${over.flightTime})`);
    assert.ok(over.projSep < clean.projSep, 'which costs window: the defender at the catch point has more time');
    assert.ok(over.clearDist > 0 && over.clearHeight > 2, 'the obstacle to clear is passed on to the throw');
  } else {
    assert.equal(over.laneBlocked, true);
    assert.equal(over.windowOpen, false);
  }
  assert.ok(over.throwType === 'touch', `expected the touch solution here, got ${over.throwType}`);
});

test('projected separation: closing speed counts more, a defender moving away / on the wrong side counts less', () => {
  const pic = (vx, vy, at) => standardPicture({ CB2: { dx: at ? at[0] : 10, dy: at ? at[1] : -12, vx, vy } });
  const w = stage(BASE, pic(0, 0));
  const still = evalOf(w, 'Z');
  restage(w, pic(0, 6)); // driving on the receiver (toward +y = toward Z)
  const closing = evalOf(w, 'Z');
  restage(w, pic(0, -6)); // bailing toward the sideline
  const away = evalOf(w, 'Z');
  assert.ok(closing.projSep < still.projSep - 0.5, `closing defender shrinks the window (${still.projSep} -> ${closing.projSep})`);
  assert.ok(away.projSep > still.projSep, `a defender moving away must stop and turn (${still.projSep} -> ${away.projSep})`);
  assert.ok(closing.closingSpeed > 4 && away.closingSpeed <= 0, `closing ${closing.closingSpeed}, away ${away.closingSpeed}`);
  assert.ok(closing.compProb < away.compProb);
  assert.ok(closing.intRisk >= away.intRisk);
  // leverage: the same 1.8 yd, underneath (between passer and receiver) is far more dangerous than over the top
  restage(w, standardPicture({ CB2: [8.2, -5.6] }));
  const under = evalOf(w, 'Z');
  assert.equal(under.laneBlocked, false, 'he is at the catch point, not in the lane');
  restage(w, standardPicture({ CB2: [11.8, -6.4] }));
  const over = evalOf(w, 'Z');
  assert.equal(under.leverage, 'under');
  assert.equal(over.leverage, 'over');
  assert.ok(under.intRisk > over.intRisk + 0.05, `undercut position is the interception threat (${under.intRisk} vs ${over.intRisk})`);
});

test('sticks: on 3rd & 8 a completion short of the marker is devalued; on 1st & 10 it is not', () => {
  const pic = { keep: [], place: { Z: [11, -6], CB2: [11, -14], H: [3, 7], NB: [3, 15], X: [9, 12], CB1: [9, 12.5], RB: [-3, -8], SS: [-3, -8.5], Y: [30, 15], FS: [30, 15.5] } };
  const third = stage(withSituation(BASE, { down: 3, distance: 8 }), pic);
  const first = stage(withSituation(BASE, { down: 1, distance: 10 }), pic);
  assert.equal(third.firstDownX, third.losX + 8);
  const deep3 = evalOf(third, 'Z');
  const short3 = evalOf(third, 'H');
  const deep1 = evalOf(first, 'Z');
  const short1 = evalOf(first, 'H');
  assert.ok(short3.windowOpen && deep3.windowOpen && short1.windowOpen && deep1.windowOpen, 'all four are open throws');
  assert.ok(short3.toSticks > 0 && deep3.toSticks < 0);
  assert.ok(short3.sticks < 0.9, `3rd & 8: a 3 yd catch is devalued (x${short3.sticks})`);
  assert.ok(deep3.sticks > 1.1, `3rd & 8: the route past the marker is worth more (x${deep3.sticks})`);
  assert.ok(short3.reasons.includes('short_of_sticks'));
  assert.ok(Math.abs(short1.sticks - 1) < 0.05, `1st & 10: the checkdown keeps its value (x${short1.sticks})`);
  assert.ok(deep3.score - short3.score > deep1.score - short1.score + 0.1, 'the marker tilts the comparison on third down');
  // 4th down is harsher still
  const fourth = stage(withSituation(BASE, { down: 4, distance: 8 }), pic);
  assert.ok(evalOf(fourth, 'H').sticks < short3.sticks);
  // red zone: a catch in the end zone is a touchdown throw
  const rz = stage(withSituation(BASE, { down: 1, distance: 9, losX: 101 }), pic);
  assert.ok(evalOf(rz, 'Z').sticks > deep1.sticks + 0.2, 'a touchdown throw is valued above an ordinary first down');
});

test('pressure, platform and the passer\'s attributes feed the accuracy and completion estimate', () => {
  const w = stage(BASE, standardPicture());
  const clean = evalOf(w, 'Z');
  w.qb.felt.level = 0.9; // what HE feels of the rush (the ground-truth pocket number is not his to read)
  const hot = evalOf(w, 'Z');
  assert.ok(hot.sigma > clean.sigma * 1.2, `pressure widens the expected aim error (${clean.sigma} -> ${hot.sigma})`);
  assert.ok(hot.compProb < clean.compProb);
  assert.equal(hot.pressure, 0.9);
  w.qb.felt.level = 0;
  w.qb.pressure = 0.9;
  assert.equal(evalOf(w, 'Z').sigma, clean.sigma, 'ground-truth pocket pressure he has not felt changes nothing');
  w.qb.pressure = 0;
  const qb = w.players[w.qb.idx];
  qb.vx = -5; // drifting backwards: feet not set
  const moving = evalOf(w, 'Z');
  qb.vx = 0;
  assert.ok(moving.platform > clean.platform && moving.sigma > clean.sigma, 'throwing on the move costs accuracy');
  // throw under pressure (tup): the better rating loses less
  const poised = stage(withAttrs(BASE, 'QB', { tup: 99 }), standardPicture());
  const rattled = stage(withAttrs(BASE, 'QB', { tup: 20 }), standardPicture());
  poised.qb.felt.level = 0.9;
  rattled.qb.felt.level = 0.9;
  assert.ok(evalOf(rattled, 'Z').sigma > evalOf(poised, 'Z').sigma * 1.3);
  // arm strength: time of flight; accuracy: sigma
  const cannon = stage(withAttrs(BASE, 'QB', { thp: 99 }), standardPicture());
  const noodle = stage(withAttrs(BASE, 'QB', { thp: 40 }), standardPicture());
  assert.ok(evalOf(cannon, 'Z').flightTime < evalOf(noodle, 'Z').flightTime - 0.05, 'throw power shortens the flight');
  assert.ok(evalOf(cannon, 'Z').projSep > evalOf(noodle, 'Z').projSep, 'and with it the defender\'s time to close');
  const sharp = stage(withAttrs(BASE, 'QB', { sac: 99, mac: 99, dac: 99 }), standardPicture());
  const wild = stage(withAttrs(BASE, 'QB', { sac: 30, mac: 30, dac: 30 }), standardPicture());
  assert.ok(evalOf(wild, 'Z').sigma > evalOf(sharp, 'Z').sigma * 1.3);
  assert.ok(evalOf(wild, 'Z').compProb < evalOf(sharp, 'Z').compProb);
  // the receiver's hands matter to the completion estimate
  const sure = stage(withAttrs(BASE, 'Z', { cth: 99, cit: 99, ctc: 99 }), standardPicture());
  const stone = stage(withAttrs(BASE, 'Z', { cth: 30, cit: 30, ctc: 30 }), standardPicture());
  assert.ok(evalOf(sure, 'Z').compProb > evalOf(stone, 'Z').compProb + 0.05);
});

test('window thresholds follow the plan sliders, the situation and the Coaching-Lab risk scale; hysteresis keeps an open window open', () => {
  // a marginal window: defender 3.8 yd away on a 19 yd throw
  const pic = standardPicture({ CB2: [10, -9.8] });
  const mk = (patch, params) => stage(withParams(withQb(BASE, patch), params || {}), pic);
  const base = evalOf(mk({}), 'Z');
  assert.ok(base.projSep > 0 && base.projSep < 1.6, `the staged window is marginal (${base.projSep} yd at arrival)`);
  const careful = mk({ minSeparation: 3, aggressiveness: 0.1, riskTolerance: 0.1 });
  const bold = mk({ minSeparation: 0.5, aggressiveness: 0.95, riskTolerance: 0.95 });
  assert.equal(evalOf(careful, 'Z').windowOpen, false, 'a careful plan passes on it');
  assert.equal(evalOf(bold, 'Z').windowOpen, true, 'an aggressive plan takes it');
  const tc = windowThresholds(careful, {});
  const tb = windowThresholds(bold, {});
  assert.ok(tc.needSep > tb.needSep && tc.needComp > tb.needComp && tc.maxInt < tb.maxInt);
  // qbRiskScale multiplies the interception risk he accepts
  const t1 = windowThresholds(mk({}, { qbRiskScale: 1 }), {});
  const t2 = windowThresholds(mk({}, { qbRiskScale: 2 }), {});
  assert.ok(Math.abs(t2.maxInt - 2 * t1.maxInt) < 1e-9);
  // clock / score: trailing late raises the aggression, protecting a lead lowers it; 4th down accepts more risk
  const trail = windowThresholds(stage(withSituation(BASE, { quarter: 4, clockSec: 100, scoreDiff: -6 }), pic), {});
  const lead = windowThresholds(stage(withSituation(BASE, { quarter: 4, clockSec: 100, scoreDiff: 6 }), pic), {});
  assert.ok(trail.needSep < t1.needSep && lead.needSep > t1.needSep && trail.maxInt > lead.maxInt);
  // hysteresis: find a plan for which the window is just closed, mark it open (as evaluateAll does), re-evaluate
  let flipped = false;
  for (let ms = 1.5; ms <= 5 && !flipped; ms += 0.1) {
    const w = stage(withQb(BASE, { minSeparation: ms }), standardPicture({ CB2: [10, -10.8] }));
    const cold = evalOf(w, 'Z');
    if (cold.windowOpen) continue;
    if (cold.reasons.length !== 1 || cold.reasons[0] !== 'tight_coverage') break;
    evaluateAll(w);
    assert.equal(w.qb.open[w.byId.Z], 0);
    w.qb.open[w.byId.Z] = 1;
    assert.equal(evalOf(w, 'Z').windowOpen, true, `a window already judged open stays open just under the threshold (minSeparation ${ms})`);
    flipped = true;
  }
  assert.ok(flipped, 'found the hysteresis band');
});

test('vision: a defender outside the cone is remembered where he was last seen; analysis may ask for the truth', () => {
  // FS starts far away; the QB looks at Z. FS then appears 7 yd from the catch point, sprinting at it, but well
  // outside a narrow vision cone around Z.
  const play = withParams(BASE, { qbVisionHalfAngleDeg: 10 });
  const far = standardPicture({ FS: [40, 20] });
  const w = stage(play, far);
  assert.ok(Math.abs(w.qb.visionHalfAngle - (10 * Math.PI) / 180) < 1e-6, 'the cone comes from P.qbVisionHalfAngleDeg');
  const z = w.players[w.byId.Z];
  w.qb.lookX = z.x;
  w.qb.lookY = z.y;
  updateVision(w); // he has the whole picture once
  const before = evalOf(w, 'Z');
  restage(w, standardPicture({ FS: { dx: 12, dy: 2.5, vx: -1, vy: -8 } }));
  w.tick += 30; // half a second later
  w.time = w.tick / 60;
  const blind = evalOf(w, 'Z');
  const truth = evalOf(w, 'Z', { omniscient: true });
  assert.ok(truth.projSep < 1, `in truth the safety arrives with the ball (${truth.projSep})`);
  assert.ok(blind.projSep > truth.projSep + 0.8, `but the quarterback did not see him come (${blind.projSep})`);
  assert.ok(Math.abs(blind.projSep - before.projSep) < 0.8, 'he still works from the old picture');
  // with a wide cone he sees him
  w.qb.visionHalfAngle = (60 * Math.PI) / 180;
  const wide = evalOf(w, 'Z');
  assert.ok(wide.projSep < blind.projSep - 0.8, `a wider cone picks the safety up (${wide.projSep})`);
  // and once his eyes have been there (updateVision with the wide cone) the memory is current
  updateVision(w);
  w.qb.visionHalfAngle = (10 * Math.PI) / 180;
  assert.ok(evalOf(w, 'Z').projSep < blind.projSep - 0.5, 'a remembered defender keeps counting after the eyes leave');
});

test('evaluateAllTargets is side-effect free and its omniscient mode is separate from the QB\'s own perception', () => {
  const w = stage(BASE, standardPicture({ MIKE: [2, -3.3] }));
  updateVision(w);
  const snapshot = () => JSON.stringify({ qb: w.qb, metrics: w.metrics, stats: w.stats, rng: w.rng, events: w.events.length, ball: w.ball,
    players: w.players.map((p) => [p.x, p.y, p.vx, p.vy, p.state, p.intent, p.brain]) });
  const s0 = snapshot();
  const out = evaluateAllTargets(w, []);
  const omni = evaluateAllTargets(w, [], { omniscient: true });
  assert.equal(snapshot(), s0, 'nothing in the world changed (no events, no draws, no metrics, no memory)');
  assert.equal(out.length, w.eligible.length);
  out.forEach((e, k) => {
    assert.equal(e.receiverIdx, w.eligible[k]);
    assert.ok(Number.isFinite(e.score) && Number.isFinite(e.windowScore));
  });
  // re-using the output array re-uses its objects (hot path: no allocation per call)
  const first = out[0];
  assert.equal(evaluateAllTargets(w, out)[0], first);
  // in a still picture the perceived and the true evaluation agree ...
  const zi = w.eligible.indexOf(w.byId.Z);
  assert.equal(out[zi].laneBlocked, true);
  assert.equal(omni[zi].laneBlocked, true);
  assert.ok(Math.abs(out[zi].projSep - omni[zi].projSep) < 0.3);
  // ... but when a defender has just moved, only the omniscient analysis knows (the QB's picture is a reaction old)
  const cb = w.players[w.byId.CB2];
  const zr = w.players[w.byId.Z];
  cb.x = zr.x + 0.5;
  cb.y = zr.y; // teleport without re-warming perception: the history still shows him 5 yd away
  const perceived = evaluateTarget(w, w.byId.Z, { reasons: [] });
  const trueEval = evaluateTarget(w, w.byId.Z, { reasons: [] }, { omniscient: true });
  assert.ok(perceived.sep > 4.5, `the QB still sees the old separation (${perceived.sep})`);
  assert.ok(trueEval.sep < 1, `the post-play analysis sees the real one (${trueEval.sep})`);
  // evaluateAll (the brain's refresh) is the one that publishes telemetry
  evaluateAll(w);
  assert.equal(w.metrics.laneBlocked[w.byId.Z], 1);
  assert.ok(w.metrics.windowScore[w.byId.Z] >= 0 && w.metrics.windowScore[w.byId.Z] <= 1);
  assert.equal(w.metrics.tick, w.tick);
});

test('no hidden information: swapping the defenders\' assignments without moving anybody changes nothing', () => {
  const w = stage(BASE, standardPicture({ MIKE: [5, -2] }));
  updateVision(w);
  const a = w.eligible.map((idx) => JSON.stringify(evaluateTarget(w, idx, { reasons: [] })));
  const lane0 = JSON.stringify(laneObstruction(w, w.players[w.qb.idx].x, w.players[w.qb.idx].y, w.players[w.byId.Z].x, w.players[w.byId.Z].y, null, {}));
  // rotate every defender's hidden assignment, brain scratch and the play's coverage call
  const defs = w.players.filter((p) => p.team === 'D');
  const asg = defs.map((p) => p.assignment);
  defs.forEach((p, i) => {
    p.assignment = asg[(i + 3) % asg.length];
    p.brain = { scrambled: i };
  });
  w.play = JSON.parse(JSON.stringify(w.play));
  w.play.defense.coverageId = 'cover0_blitz';
  w.play.defense.disguiseId = 'cover2_shell';
  w.play.defense.players.forEach((p) => { p.assignment = { type: 'man', targetId: 'Z', technique: 'press', leverage: 'inside', cushion: 1 }; });
  const b = w.eligible.map((idx) => JSON.stringify(evaluateTarget(w, idx, { reasons: [] })));
  assert.deepEqual(b, a, 'the evaluation depends only on what he can see');
  const lane1 = JSON.stringify(laneObstruction(w, w.players[w.qb.idx].x, w.players[w.qb.idx].y, w.players[w.byId.Z].x, w.players[w.byId.Z].y, null, {}));
  assert.equal(lane1, lane0);
  // derived ratings of the defenders are invisible too (generic closing speed / reach from the visible body)
  const cb = w.players[w.byId.CB2];
  cb.d = Object.assign({}, cb.d, { maxSpeed: 20, closeBurst: 5, reactionTime: 0.01 });
  assert.deepEqual(w.eligible.map((idx) => JSON.stringify(evaluateTarget(w, idx, { reasons: [] }))), a);
});

test('leadPoint leads a moving receiver; the evaluation leads him to the catch point', () => {
  const w = stage(BASE, standardPicture({ Z: { dx: 10, dy: -6, vx: 0, vy: -7 } }));
  const z = w.players[w.byId.Z];
  const lp = leadPoint(w, z.idx, 22, 0.3, {});
  assert.ok(lp.y < z.y - 3, 'the lead point is ahead of him along his velocity');
  assert.ok(lp.t > 0.4 && lp.dist > 15);
  const e = evalOf(w, 'Z');
  assert.ok(e.catchY < z.y - 3 && Math.abs(e.catchX - z.x) < 1, `the catch point is where ball and receiver meet (${e.catchY} vs ${z.y})`);
  assert.ok(e.aimY <= e.catchY + 1e-9, 'the aim point is at or ahead of the catch point');
  assert.ok(OPEN_WINDOW_YD > 0);
});
