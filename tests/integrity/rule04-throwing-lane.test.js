// SIMULATION INTEGRITY RULE 4 (SPEC section 16):
//   "A defender occupying a throwing lane must influence the quarterback's decision even when the intended receiver
//    has substantial separation."
//
// Scenario (built with custom per-defender assignments, the Coaching-Lab way):
//   - The tight end Y is the FIRST read and runs a 14 yd curl: he sits down about 10 yd downfield, 5 yd right of the
//     ball. Every defender who could cover him is parked far away, so he is wide open (nearest defender 6+ yd).
//   - Second read: X on a hitch on the other side, in man coverage.
//   - LANE version: the MIKE sits in a small custom zone 4 yd downfield EXACTLY on the line from the quarterback's
//     set point to the spot where Y sits. He is not covering Y (he is 7-8 yd short of him) - he is just in the way
//     of the ball, the classic "underneath linebacker in the throwing lane".
//   - CONTROL version: identical, but the MIKE's zone is 10 yd to the side, off the line. (Measured while writing the
//     suite: at 8 yd a zone linebacker who reads the quarterback's eyes still drives into the lane before the release
//     in roughly a quarter of the seeds and the quarterback pulls the ball down - which is the rule at work, but not
//     a clean "lane clear" control. At 10 yd he cannot get there.)
//
// The rule is proven by the DIFFERENCE between the two versions over many seeds:
//   control: the quarterback throws his first read, Y, in the large majority of seeds;
//   lane:    in the large majority of seeds he does NOT drive that ball through the linebacker. Acceptable football
//            answers are: a different target / no throw, a throw to Y only once the lane has physically cleared
//            (the linebacker is >= 2 yd off the ball's line at the release), or an arcing throw (touch / lob / high)
//            over him. A flat throw to Y with the linebacker standing on the line is the failure.
//   log:     the decision log explains it with a lane-related event about Y that NAMES THE LINEBACKER in the lane
//            version; in the control version no such event names him (a pass rusher with his hands up may still
//            close a lane for a moment - that is a different, equally physical, lane event).
// A quarterback who only looks at receiver separation (Y has the same separation in both versions) cannot pass.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, defaultPlay, withRoute, withBlockers, withProgression, withOverrides, parkedZone, runSeeds, seedList,
  recPlayer, releaseTickOf, fraction, mean, fmt, ticksOf,
} from './helpers.js';

const SEEDS = seedList(30, 4400);
const QB_SET = { dx: -8.1, dy: 0 }; // where a gun_5 drop sets up (ball frame); only used to place the linebacker
const LANE_DX = 4; // depth of the linebacker's spot

function scenario(mikeOffsetY) {
  let p = defaultPlay();
  p = withRoute(p, 'Y', 'curl', { depth: 14 });
  p = withRoute(p, 'X', 'hitch');
  p = withBlockers(p, ['Z', 'H', 'RB']);
  p = withProgression(p, ['Y', 'X']);
  // Where Y's curl ends, in the ball frame.
  const y = p.offense.players.find((q) => q.id === 'Y');
  const last = y.route.points[y.route.points.length - 1];
  const spot = { dx: y.align.dx + last.dx, dy: y.align.dy + last.dy };
  const f = (LANE_DX - QB_SET.dx) / (spot.dx - QB_SET.dx);
  const laneDy = QB_SET.dy + f * (spot.dy - QB_SET.dy);
  p = withOverrides(p, {
    MIKE: parkedZone(LANE_DX, laneDy + mikeOffsetY, 3),
    CB1: { type: 'man', targetId: 'X', technique: 'off', leverage: 'inside', cushion: 5 },
    // everybody else in coverage is parked well away from Y and from the lane
    WILL: parkedZone(6, 10, 4),
    SS: parkedZone(20, 14, 6),
    FS: parkedZone(27, 2, 6),
    CB2: parkedZone(20, -21, 6),
    NB: parkedZone(8, -22, 4),
  });
  return { play: p, spot };
}

const LANE = scenario(0);
const CONTROL = scenario(10);

/** Perpendicular distance from point p to segment a-b. */
function segDist(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  let t = l2 > 0 ? ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function isLaneEvent(e) {
  if (e.type === 'lane_blocked') return true;
  if (e.data && e.data.laneBlocked === true) return true;
  return typeof e.text === 'string' && /\blane\b/i.test(e.text) && /(block|occup|obstruct|clog|in the)/i.test(e.text);
}

function aboutY(e) {
  return e.target === 'Y' || (e.data && (e.data.from === 'Y' || e.data.receiver === 'Y' || e.data.targetId === 'Y')) || /\bY\b/.test(e.text || '');
}

/** The lane event names the parked linebacker as the body in the lane (in its data or in its sentence). */
function namesMike(e) {
  if (/\bMIKE\b/.test(e.text || '')) return true;
  if (!e.data) return false;
  for (const k of Object.keys(e.data)) if (e.data[k] === 'MIKE') return true;
  return false;
}

function analyse(row) {
  const rec = row.recording;
  const rel = releaseTickOf(row.events);
  const relEvent = row.events.find((e) => e.type === 'throw_release');
  const target = relEvent ? relEvent.target : null;
  const out = {
    seed: row.seed,
    events: row.events,
    outcome: row.result.outcome,
    target,
    releaseTick: relEvent ? rel : -1,
    type: relEvent && relEvent.data ? relEvent.data.type : null,
    laneEventAboutY: row.events.some((e) => isLaneEvent(e) && aboutY(e) && namesMike(e)),
    clearance: NaN,
    ySeparation: NaN,
  };
  // Y's true separation and the linebacker's distance from the ball's line, at the release (or at 2.3 s when
  // there was no throw).
  const tick = Math.min(rec.frames.length - 1, relEvent ? rel : ticksOf(2.3));
  const yPos = recPlayer(rec, tick, 'Y');
  const qb = recPlayer(rec, tick, 'QB');
  const mike = recPlayer(rec, tick, 'MIKE');
  let sep = Infinity;
  for (const id of rec.meta.playerIds.slice(11)) {
    const d = recPlayer(rec, tick, id);
    sep = Math.min(sep, Math.hypot(d.x - yPos.x, d.y - yPos.y));
  }
  out.ySeparation = sep;
  out.clearance = segDist(mike, qb, yPos);
  return out;
}

const ARC_TYPES = ['touch', 'lob', 'high'];

test('rule 4: a linebacker in the throwing lane changes the quarterback\'s decision although the receiver is wide open', (t) => {
  const lane = runSeeds(LANE.play, SEEDS, { record: true }).map(analyse);
  const ctrl = runSeeds(CONTROL.play, SEEDS, { record: true }).map(analyse);

  // Premises of the experiment (if these fail the scenario, not the quarterback, is broken).
  assert.ok(mean(lane.map((r) => r.ySeparation)) >= 6, `Y must be wide open in the lane version (mean separation ${fmt(mean(lane.map((r) => r.ySeparation)))} yd)`);
  assert.ok(fraction(lane, (r) => r.ySeparation >= 5) >= 0.9, 'Y must have 5+ yd of separation in (almost) every seed of the lane version');
  assert.ok(mean(ctrl.map((r) => r.clearance)) >= 5, `the control linebacker must be well off the line (mean ${fmt(mean(ctrl.map((r) => r.clearance)))} yd)`);

  // CONTROL: first read open, lane clear -> he throws it to Y.
  const ctrlToY = fraction(ctrl, (r) => r.target === 'Y');
  const ctrlComplete = fraction(ctrl, (r) => r.target === 'Y' && r.outcome === 'complete');
  // LANE: a flat ball to Y with the linebacker within 2 yd of its line is the forbidden decision.
  const forced = lane.filter((r) => r.target === 'Y' && r.clearance < 2 && ARC_TYPES.indexOf(r.type) < 0);
  const laneToY = fraction(lane, (r) => r.target === 'Y');
  // "On time": released no later than 0.3 s after the same seed's control throw.
  const onTime = lane.filter((r, i) => r.target === 'Y' && ctrl[i].target === 'Y' && r.releaseTick <= ctrl[i].releaseTick + ticksOf(0.3));
  t.diagnostic(`control: ${fmt(100 * ctrlToY, 0)} % thrown to Y (${fmt(100 * ctrlComplete, 0)} % complete), release ${fmt(mean(ctrl.filter((r) => r.releaseTick >= 0).map((r) => r.releaseTick)) * DT)} s`);
  t.diagnostic(`lane: ${fmt(100 * laneToY, 0)} % thrown to Y, ${forced.length}/${lane.length} forced through the lane, ${onTime.length} on time; outcomes ${JSON.stringify(count(lane.map((r) => r.target || r.outcome)))}; Y separation ${fmt(mean(lane.map((r) => r.ySeparation)))} yd; LB off the line by ${fmt(mean(lane.map((r) => r.clearance)))} yd`);

  assert.ok(ctrlToY >= 0.8, `with a clear lane the quarterback threw his wide-open first read in only ${fmt(100 * ctrlToY, 0)} % of seeds`);
  assert.ok(forced.length <= lane.length * 0.15, `the quarterback threw a flat ball to Y through the linebacker in ${forced.length}/${lane.length} seeds (seeds ${forced.slice(0, 8).map((r) => r.seed).join(', ')})`);
  // The decision really changed: the on-time first-read throw mostly disappears.
  assert.ok(onTime.length <= lane.length * 0.3, `the on-time throw to Y still happened in ${onTime.length}/${lane.length} seeds with a defender in the lane`);
  assert.ok(ctrlToY - onTime.length / lane.length >= 0.5, 'the lane defender must take away at least half of the on-time first-read throws');
});

test('rule 4: the decision log explains it - a lane event about the first read, absent when the lane is clear', (t) => {
  const seeds = SEEDS.slice(0, 20);
  const lane = runSeeds(LANE.play, seeds, { record: true }).map(analyse);
  const ctrl = runSeeds(CONTROL.play, seeds, { record: true }).map(analyse);
  const logged = fraction(lane, (r) => r.laneEventAboutY);
  const falseAlarm = fraction(ctrl, (r) => r.laneEventAboutY);
  t.diagnostic(`lane-related decision event about Y: lane version ${fmt(100 * logged, 0)} %, control ${fmt(100 * falseAlarm, 0)} %`);
  assert.ok(logged >= 0.85, `only ${fmt(100 * logged, 0)} % of lane-version plays logged a throwing-lane event about Y naming the linebacker`);
  assert.ok(falseAlarm <= 0.15, `${fmt(100 * falseAlarm, 0)} % of control plays blamed the linebacker for a blocked lane to Y although he is 10 yd off it`);
  // The event is a real QB decision record: timestamped, plain English, with numbers.
  for (const r of lane) {
    const e = r.events.find((x) => isLaneEvent(x) && aboutY(x) && namesMike(x));
    if (!e) continue;
    assert.equal(typeof e.text, 'string');
    assert.ok(e.text.length > 10, 'the lane event needs a plain-English sentence');
    assert.ok(e.data && typeof e.data === 'object', 'a QB decision event must carry the numbers it was decided on');
    assert.ok(Number.isFinite(e.t) && e.t > 0, 'the lane event must be timestamped after the snap');
    assert.equal(e.actor, 'QB', 'the lane event is a quarterback decision');
  }
});

function count(list) {
  const out = {};
  for (const k of list) out[k] = (out[k] || 0) + 1;
  return out;
}
