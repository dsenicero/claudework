// Ball-carrier intelligence (src/sim/carrier.js): lane choice from PERCEIVED defenders, sideline / clock / sticks /
// goal-line awareness, the physical cost of turning upfield after the catch, moves, the quarterback slide and the
// interception return.

import test from 'node:test';
import assert from 'node:assert/strict';

import { FIELD, OFFENSE_COUNT } from '../../src/core/constants.js';
import {
  update as updateCarrier, chooseLane, runWithBall, carrierGoalDir, init as initCarrier,
  AVOID_RANGE, LOOK_AHEAD, SIDELINE_MARGIN, DIVE_DIST, LANE_FAN_DEG, STUMBLE_SPEED_FRAC, SECURE_SPEED_FRAC, CATCH_SECURE_SEC,
} from '../../src/sim/carrier.js';
import { scene, miniStep, runScene, rated, eventsOf, allFinite } from './helpers.js';

const AVG = rated(70);
const DEG = Math.PI / 180;

// let everybody stand / run for a few ticks so the perception history holds the picture (no brains)
function warm(world, ticks) {
  for (let i = 0; i < ticks; i++) miniStep(world, { noCarrier: true, noPursuit: true });
  return world;
}

function plan(world) {
  return chooseLane(world, world.scene.carrier, {});
}

test('exports and goal direction', () => {
  const w = scene({ carrier: { x: 50, y: 26, vx: 5, vy: 0, attrs: AVG } });
  assert.equal(carrierGoalDir(w.players[w.scene.carrier]), 1);
  assert.equal(carrierGoalDir(w.players[OFFENSE_COUNT]), -1);
  assert.ok(AVOID_RANGE > 10 && LOOK_AHEAD > 3 && SIDELINE_MARGIN > 0 && DIVE_DIST > 0);
  assert.ok(LANE_FAN_DEG.length >= 5 && LANE_FAN_DEG[0] === 0);
  assert.doesNotThrow(() => initCarrier(w));
});

test('with nobody around the carrier runs straight at the goal line and scores', () => {
  const w = scene({ carrier: { x: 60, y: 20, vx: 6, vy: 0, attrs: AVG } });
  warm(w, 5);
  const p = plan(w);
  assert.ok(Math.abs(p.ang) < 1e-9, 'heading 0 = straight upfield');
  assert.equal(p.threats, 0);
  assert.equal(p.tc, Infinity);
  assert.equal(p.move, '');
  const r = runScene(w, 900);
  assert.equal(r.reason, 'touchdown');
  assert.ok(Math.abs(r.endY - 20) < 1.5, 'no wandering');
  assert.ok(r.endX >= FIELD.GOAL_FAR);
});

test('the carrier picks the open side when defenders overload one side', () => {
  for (const side of [1, -1]) {
    const w = scene({
      carrier: { x: 50, y: 26.6, vx: 7, vy: 0, attrs: AVG },
      defenders: [
        { x: 58, y: 26.6 + side * 3, attrs: AVG },
        { x: 59, y: 26.6 + side * 7, attrs: AVG },
        { x: 61, y: 26.6 + side * 1, attrs: AVG },
      ],
    });
    warm(w, 30);
    const p = plan(w);
    assert.equal(p.threats, 3);
    assert.ok(Math.sin(p.ang) * side < -0.1, `defenders on side ${side}: lane heading ${(p.ang / DEG).toFixed(0)} deg goes the other way`);
    assert.ok(Math.cos(p.ang) > 0, 'and still upfield');
    // played out for a second: he has moved away from the overload
    const c = w.players[w.scene.carrier];
    const y0 = c.y;
    for (let k = 0; k < 50 && w.phase !== 'dead'; k++) miniStep(w, { noPursuit: true });
    assert.ok((c.y - y0) * side < -1, `drifted ${(c.y - y0).toFixed(1)} yd`);
  }
});

test('lane choice uses the PERCEIVED defender: a defender who has just moved is still avoided where he was', () => {
  const w = scene({
    carrier: { x: 50, y: 26, vx: 7, vy: 0, attrs: AVG },
    defenders: [{ x: 57, y: 28.5, attrs: AVG }],
  });
  warm(w, 30);
  const before = plan(w);
  assert.ok(Math.sin(before.ang) < -0.05, 'cuts away from the defender on his left');
  // teleport the defender to the other side: this tick the carrier has not seen it yet
  const d = w.players[w.scene.defenders[0]];
  d.y = 23.5;
  const same = plan(w);
  assert.equal(same.ang, before.ang, 'no instant knowledge of the true position');
  // once his reaction time has passed he sees it and goes the other way
  warm(w, 40);
  const after = plan(w);
  assert.ok(Math.sin(after.ang) > 0.05, 'now he cuts back the other way');
});

test('a defender closing from behind is sensed late: awareness widens what the carrier notices', () => {
  // defender 4 yd directly behind a carrier who runs upfield (believed nearer 6 by the time he is noticed): outside
  // the cone and outside the "feel" radius of a low-awareness runner, inside that of an aware one
  const mk = (awr) => {
    const w = scene({ carrier: { x: 50, y: 26, vx: 7, vy: 0, attrs: rated(70, { awr }) }, defenders: [{ x: 46, y: 26, vx: 7, vy: 0, attrs: AVG }] });
    warm(w, 30);
    return plan(w).threats;
  };
  assert.equal(mk(10), 0, 'the unaware runner does not know he is being chased');
  assert.equal(mk(99), 1, 'the aware one feels him');
  // in front of him everybody sees the defender
  const front = scene({ carrier: { x: 50, y: 26, vx: 7, vy: 0, attrs: rated(70, { awr: 10 }) }, defenders: [{ x: 58, y: 27, attrs: AVG }] });
  warm(front, 30);
  assert.equal(plan(front).threats, 1);
});

test('right after the catch his eyes are still on the ball: the defender downfield is not seen yet', () => {
  // caught facing the quarterback (throw came from x = 29); a defender 6 yd downfield of him
  const w = scene({
    carrier: { x: 50, y: 26, vx: 0, vy: 0, heading: Math.PI, attrs: rated(70, { awr: 40 }) },
    defenders: [{ x: 57, y: 26.5, attrs: AVG }],
    throwFrom: { x: 29, y: 26.6 },
  });
  assert.equal(plan(w).threats, 0, 'eyes on the ball at the catch');
  for (let k = 0; k < 45; k++) miniStep(w, { noPursuit: true });
  assert.equal(plan(w).threats, 1, 'head comes round within three quarters of a second');
});

test('turning upfield costs time: a comeback caught facing the quarterback gains less than a route caught in stride', () => {
  // same spot, same time budget, nobody near: momentum at the catch decides how far he gets in 1.2 s
  const gainAfter = (vx, vy, heading, attrs) => {
    const w = scene({ carrier: { x: 50, y: 26, vx, vy, heading, attrs: attrs || AVG } });
    for (let k = 0; k < 72; k++) miniStep(w);
    return w.players[w.scene.carrier].x - 50;
  };
  const inStride = gainAfter(8.5, 0);
  const crosser = gainAfter(1, 8.5);
  const comeback = gainAfter(-5, 0, Math.PI);
  const standing = gainAfter(0, 0, Math.PI);
  assert.ok(inStride > 9.5, `in stride: ${inStride.toFixed(1)} yd in 1.2 s`);
  assert.ok(inStride > crosser + 1, `a crosser has to bend it upfield (${crosser.toFixed(1)})`);
  assert.ok(crosser > standing, `but keeps his speed (${crosser.toFixed(1)} vs standing ${standing.toFixed(1)})`);
  assert.ok(standing > comeback + 0.8, `coming back to the ball he must stop and turn (${comeback.toFixed(1)})`);
  assert.ok(comeback < inStride - 4.5, 'several yards lost to the turn');
  // agility / change of direction shorten the turn
  const quick = gainAfter(-5, 0, Math.PI, rated(70, { agi: 99, cod: 99, acc: 99 }));
  const slow = gainAfter(-5, 0, Math.PI, rated(70, { agi: 30, cod: 30, acc: 30 }));
  assert.ok(quick > slow + 0.8, `agile ${quick.toFixed(1)} vs stiff ${slow.toFixed(1)}`);
});

test('near the sideline with grass available he stays in bounds', () => {
  for (const y of [1.2, FIELD.WIDTH - 1.2]) {
    const inside = y < 10 ? 1 : -1;
    // a defender coming from the field side squeezes him toward the sideline, but there is room up the boundary
    const w = scene({
      carrier: { x: 50, y, vx: 8, vy: 0, attrs: AVG },
      defenders: [{ x: 62, y: y + inside * 9, attrs: AVG }],
    });
    let minEdge = Infinity;
    const c = w.players[w.scene.carrier];
    for (let k = 0; k < 90 && w.phase !== 'dead' && w.events.length === 0; k++) {
      miniStep(w);
      minEdge = Math.min(minEdge, Math.min(c.y, FIELD.WIDTH - c.y));
    }
    assert.ok(minEdge > 0.2, `stays in bounds (closest ${minEdge.toFixed(2)} yd from the line)`);
    assert.notEqual(w.dead && w.dead.reason, 'out_of_bounds');
    assert.ok(c.x > 54, 'and keeps gaining ground');
  }
});

test('alone on the sideline he runs it all the way without stepping out', () => {
  const w = scene({ carrier: { x: 40, y: 0.9, vx: 8, vy: -0.5, attrs: AVG } });
  const r = runScene(w, 900);
  assert.equal(r.reason, 'touchdown');
});

test('he is ruled out of bounds when his momentum carries him out; with room to turn he stays in', () => {
  // caught on the boundary running hard at the sideline: no cut can keep him in
  for (const [vx, vy, y] of [[6, -6, 0.9], [7, -4, 0.8]]) {
    const w = scene({ carrier: { x: 50, y, vx, vy, attrs: AVG } });
    const r = runScene(w, 400);
    assert.equal(r.reason, 'out_of_bounds', `(${vx}, ${vy}) from y = ${y}`);
    assert.ok(r.endY <= 0, 'over the near sideline');
    assert.ok(r.gain > 0 && r.gain < 6, `marked where he went out (${r.gain.toFixed(1)} yd)`);
    assert.equal(eventsOf(w, 'tackle').length, 0);
  }
  // a shallower angle he can still hold: he tight-ropes it and keeps going
  const w = scene({ carrier: { x: 50, y: 0.6, vx: 8, vy: -2, attrs: AVG } });
  const r = runScene(w, 900);
  assert.equal(r.reason, 'touchdown');
  // mirrored on the far sideline
  const far = scene({ carrier: { x: 50, y: FIELD.WIDTH - 0.9, vx: 6, vy: 6, attrs: AVG } });
  const rf = runScene(far, 400);
  assert.equal(rf.reason, 'out_of_bounds');
  assert.ok(rf.endY >= FIELD.WIDTH);
});

test('he never runs out of bounds backward', () => {
  // defenders ahead, sideline beside him: stepping out would only be possible by giving ground
  for (let s = 1; s <= 15; s++) {
    const w = scene({
      seed: s,
      carrier: { x: 50, y: 2, vx: 0, vy: 0, heading: Math.PI, attrs: AVG },
      defenders: [{ x: 53, y: 3, vx: -3, vy: 0, attrs: AVG }, { x: 53, y: 6, vx: -3, vy: -1, attrs: AVG }],
    });
    const r = runScene(w, 400);
    if (r.reason === 'out_of_bounds') assert.ok(r.gain > -1, `out of bounds at ${r.gain.toFixed(1)} yd`);
  }
});

test('clock: late in the half and not ahead he gets out of bounds; protecting a lead he stays in', () => {
  const mk = (situation) => scene({
    situation,
    carrier: { x: 50, y: 2.5, vx: 7, vy: -1, attrs: AVG },
    defenders: [{ x: 64, y: 9, vx: -4, vy: -2, attrs: AVG }, { x: 66, y: 3, vx: -5, vy: 0, attrs: AVG }],
  });
  const hurry = mk({ quarter: 4, clockSec: 40, scoreDiff: -4 });
  const normal = mk({ quarter: 1, clockSec: 600, scoreDiff: 0 });
  const lead = mk({ quarter: 4, clockSec: 100, scoreDiff: 7 });
  const rh = runScene(hurry, 400);
  assert.equal(rh.reason, 'out_of_bounds', 'two-minute drill: step out and stop the clock');
  assert.ok(rh.gain > 0, 'going forward');
  assert.equal(hurry.players[hurry.scene.carrier].brain.car.clock, 1);
  assert.equal(normal.players[normal.scene.carrier].brain.car, undefined);
  const rl = runScene(lead, 400);
  assert.notEqual(rl.reason, 'out_of_bounds', 'ahead late: keep the clock running');
  assert.equal(lead.players[lead.scene.carrier].brain.car.clock, -1);
  const rn = runScene(normal, 400);
  assert.equal(normal.players[normal.scene.carrier].brain.car.clock, 0);
  assert.ok(['tackle', 'out_of_bounds', 'touchdown'].includes(rn.reason));
});

test('sticks and goal line: with contact coming and the line within reach he dives straight for it', () => {
  // first-down marker 1.5 yd ahead, tackler closing from the front
  const sticks = scene({
    firstDownX: 51.5,
    carrier: { x: 50, y: 26, vx: 6, vy: 0, attrs: rated(70, { agi: 95, cod: 95 }) },
    defenders: [{ x: 53.2, y: 26.6, vx: -5, vy: 0, attrs: AVG }],
  });
  warm(sticks, 12);
  const p = plan(sticks);
  if (sticks.players[sticks.scene.carrier].x < 51.5) {
    assert.equal(p.move, 'dive');
    assert.ok(Math.abs(p.ang) < 1e-9, 'straight ahead, no dancing short of the sticks');
  }
  // goal line 1.5 yd ahead
  const goal = scene({
    carrier: { x: 108.5, y: 26, vx: 6, vy: 0, attrs: rated(70, { agi: 95, cod: 95 }) },
    defenders: [{ x: 111.6, y: 26.5, vx: -5, vy: 0, attrs: AVG }],
  });
  warm(goal, 10);
  const g = plan(goal);
  if (goal.players[goal.scene.carrier].x < FIELD.GOAL_FAR) {
    assert.equal(g.move, 'dive');
    assert.ok(Math.abs(g.ang) < 1e-9);
  }
  // far from both lines the same elusive runner makes a move instead
  const open = scene({
    firstDownX: 70,
    carrier: { x: 50, y: 26, vx: 6, vy: 0, attrs: rated(70, { agi: 95, cod: 95 }) },
    defenders: [{ x: 53.2, y: 26.6, vx: -5, vy: 0, attrs: AVG }],
  });
  warm(open, 12);
  assert.notEqual(plan(open).move, 'dive');
});

test('goal-line: a carrier who gets the ball across x = 110 scores before he can be tackled', () => {
  const w = scene({
    carrier: { x: 109.2, y: 26, vx: 7, vy: 0, attrs: AVG },
    defenders: [{ x: 113, y: 26.5, vx: -3, vy: 0, attrs: AVG }],
  });
  const r = runScene(w, 120);
  assert.equal(r.reason, 'touchdown');
  assert.ok(r.endX >= FIELD.GOAL_FAR);
  assert.equal(eventsOf(w, 'tackle').length, 0);
});

test('moves by attributes: the elusive back jukes, the power back lowers his shoulder', () => {
  const mk = (attrs, body) => {
    const w = scene({
      firstDownX: 80,
      carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs, body },
      defenders: [{ x: 54.6, y: 26.2, vx: -4, vy: 0, attrs: AVG }],
    });
    warm(w, 10);
    return w;
  };
  const elusive = mk(rated(70, { agi: 99, cod: 99, acc: 95, str: 35 }), { weightLb: 185 });
  const power = mk(rated(70, { agi: 35, cod: 35, acc: 50, str: 99 }), { weightLb: 250 });
  const pe = plan(elusive);
  const pp = plan(power);
  assert.ok(pe.tc < 0.6 && pp.tc < 0.6, 'contact is imminent for both');
  assert.equal(pe.move, 'juke');
  assert.equal(pp.move, 'power');
  assert.ok(pe.threatIdx === elusive.scene.defenders[0]);
  // the juke is a lateral cut (within the fan, 30-65 degrees off his lane); power keeps the lane
  assert.ok(Math.abs(Math.sin(pe.ang)) > 0.3, `juke heading ${(pe.ang / DEG).toFixed(0)} deg`);
  // the juke is committed for a few ticks and not repeated on the same tackler
  runWithBall(elusive, elusive.scene.carrier);
  const car = elusive.players[elusive.scene.carrier].brain.car;
  assert.equal(car.move, 'juke');
  assert.equal(car.jk, elusive.scene.defenders[0]);
  assert.ok(car.lock > elusive.tick);
  const ang = car.ang;
  elusive.tick += 2;
  runWithBall(elusive, elusive.scene.carrier);
  assert.equal(car.ang, ang, 'locked into the cut');
});

test('moves are intents only: the carrier never moves himself and makes no random draws', () => {
  const w = scene({ carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: AVG }, defenders: [{ x: 55, y: 26.3, vx: -4, vy: 0, attrs: AVG }] });
  warm(w, 10);
  const c = w.players[w.scene.carrier];
  const snap = [c.x, c.y, c.vx, c.vy, c.heading, c.speed, w.rng.s, w.events.length];
  for (let k = 0; k < 10; k++) {
    w.tick++;
    updateCarrier(w);
  }
  assert.deepEqual([c.x, c.y, c.vx, c.vy, c.heading, c.speed, w.rng.s, w.events.length], snap);
  assert.equal(c.state, 'carrier');
  assert.equal(c.intent.mode, 'run');
  assert.ok(Math.abs(Math.hypot(c.intent.tx - c.x, c.intent.ty - c.y) - LOOK_AHEAD) < 1.5, 'the intent target runs ahead of him');
  // chooseLane is side-effect free
  const before = JSON.stringify([c.intent, c.brain, c.state]);
  chooseLane(w, w.scene.carrier, {});
  chooseLane(w, w.scene.carrier);
  assert.equal(JSON.stringify([c.intent, c.brain, c.state]), before);
});

test('update is a no-op outside after_catch / return and without a carrier', () => {
  const w = scene({ carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: AVG } });
  const c = w.players[w.scene.carrier];
  const intent = JSON.stringify(c.intent);
  w.phase = 'live';
  updateCarrier(w);
  assert.equal(JSON.stringify(c.intent), intent);
  w.phase = 'after_catch';
  w.ball.state = 'air';
  updateCarrier(w);
  assert.equal(JSON.stringify(c.intent), intent);
  w.ball.state = 'held';
  w.ball.carrier = -1;
  updateCarrier(w);
  assert.equal(JSON.stringify(c.intent), intent);
  w.ball.carrier = c.idx;
  c.state = 'down';
  updateCarrier(w);
  assert.equal(JSON.stringify(c.intent), intent);
  assert.equal(c.state, 'down');
});

test('off balance after a broken tackle he cannot ask for full speed', () => {
  const w = scene({ carrier: { x: 50, y: 26, vx: 5, vy: 0, attrs: AVG } });
  const c = w.players[w.scene.carrier];
  w.stats.catchTick = w.tick - 120; // the ball is long since tucked away
  updateCarrier(w);
  assert.ok(Math.abs(c.intent.speed - c.d.maxSpeed) < 1e-9);
  c.balance = 0.4;
  w.tick++;
  updateCarrier(w);
  const want = c.d.maxSpeed * (STUMBLE_SPEED_FRAC + (1 - STUMBLE_SPEED_FRAC) * 0.4);
  assert.ok(Math.abs(c.intent.speed - want) < 1e-9);
  // and while stunned he gets no new intent at all
  c.stun = 0.2;
  c.intent.tx = -99;
  w.tick += 5;
  updateCarrier(w);
  assert.equal(c.intent.tx, -99);
});

test('a scrambling quarterback slides before contact and is down at that spot', () => {
  const w = scene({
    qb: true,
    carrier: { x: 48, y: 26, vx: 6.5, vy: 0, attrs: AVG },
    defenders: [{ x: 58, y: 26.4, vx: -5, vy: 0, attrs: AVG }],
  });
  assert.ok(w.scene.carrier === w.qb.idx);
  assert.ok(w.players[w.qb.idx].x > w.losX);
  const qb = w.players[w.qb.idx];
  let slideX = -1;
  for (let k = 0; k < 200 && w.phase !== 'dead'; k++) {
    miniStep(w, { carrierBrain: (world) => runWithBall(world, world.qb.idx) });
    if (slideX < 0 && (qb.state === 'slide' || qb.state === 'down')) slideX = qb.x;
  }
  assert.equal(w.dead && w.dead.reason, 'tackle', 'he is down by contact rules: the play ends');
  const t = eventsOf(w, 'tackle');
  assert.equal(t.length, 1);
  assert.equal(t[0].data.slide, true);
  assert.equal(t[0].actor, qb.id);
  assert.equal(eventsOf(w, 'broken_tackle').length + eventsOf(w, 'missed_tackle').length, 0, 'nobody hit him');
  assert.equal(w.stats.tacklerIdx, -1, 'no tackler is credited');
  assert.ok(w.dead.x > 49 && w.dead.x < 58, `slid at x = ${w.dead.x.toFixed(1)} before the defender got there`);
  assert.ok(Math.abs(w.dead.x - slideX) < 0.6, 'down where he gave himself up');
  const d = w.players[w.scene.defenders[0]];
  assert.ok(Math.hypot(d.x - qb.x, d.y - qb.y) > 0.9, 'before contact');
});

test('a quarterback within reach of the sticks dives for them instead of sliding', () => {
  const w = scene({
    qb: true,
    firstDownX: 47.2,
    carrier: { x: 46, y: 26, vx: 6.5, vy: 0, attrs: AVG },
    defenders: [{ x: 49.3, y: 26.4, vx: -5, vy: 0, attrs: AVG }],
  });
  warm(w, 6);
  const p = plan(w);
  if (w.players[w.qb.idx].x < 47.2) {
    assert.equal(p.slide, false);
    assert.equal(p.move, 'dive');
  }
});

test('interception return: the returner runs toward x = 0 and scores if nobody is near', () => {
  const w = scene({ returner: true, carrier: { x: 60, y: 30, vx: 0, vy: 0, attrs: AVG } });
  const c = w.players[w.scene.carrier];
  assert.ok(c.idx >= OFFENSE_COUNT);
  assert.equal(carrierGoalDir(c), -1);
  warm(w, 3);
  const p = plan(w);
  assert.ok(Math.abs(Math.abs(p.ang) - Math.PI) < 1e-9, 'heading pi = toward x = 0');
  const r = runScene(w, 900);
  assert.equal(r.reason, 'touchdown');
  assert.ok(r.endX <= FIELD.GOAL_NEAR);
  assert.ok(r.gain >= 49.9, 'gain is measured toward his goal');
});

test('interception return: he avoids the offensive players in his way and they can tackle him', () => {
  let tackled = 0;
  let scored = 0;
  for (let s = 1; s <= 20; s++) {
    const w = scene({
      seed: s,
      returner: true,
      carrier: { x: 62, y: 30, vx: -5, vy: 0, attrs: AVG },
      defenders: [{ x: 52, y: 31, attrs: AVG }, { x: 48, y: 27, attrs: AVG }, { x: 44, y: 33, attrs: AVG }],
    });
    const c = w.players[w.scene.carrier];
    for (let k = 0; k < 25; k++) miniStep(w);
    assert.ok(c.vx < 0, 'running toward x = 0');
    const r = runScene(w, 900);
    if (r.reason === 'tackle') {
      tackled++;
      assert.ok(w.stats.tacklerIdx >= 0 && w.stats.tacklerIdx < OFFENSE_COUNT, 'tackled by an offensive player');
      assert.ok(r.endX < 62);
    } else if (r.reason === 'touchdown') scored++;
  }
  assert.ok(tackled >= 12, `tackled ${tackled}/20, scored ${scored}`);
});

test('blockers ahead: a team-mate between the carrier and a defender makes that lane more attractive', () => {
  const mk = (withBlocker) => {
    const w = scene({
      carrier: { x: 50, y: 26, vx: 7, vy: 0, attrs: AVG },
      defenders: [{ x: 60, y: 29, attrs: AVG }, { x: 60, y: 23, attrs: AVG }],
      teammates: withBlocker ? [{ x: 58.5, y: 28.6, attrs: AVG }] : [],
    });
    warm(w, 30);
    return plan(w);
  };
  const free = mk(false);
  const blocked = mk(true);
  assert.ok(blocked.score >= free.score, 'the blocker buys time on his side');
  assert.ok(Math.sin(blocked.ang) >= Math.sin(free.ang) - 1e-9, 'and the lane leans toward the blocked defender');
  assert.ok(Math.sin(blocked.ang) > 0, `he runs behind his blocker (${(blocked.ang / DEG).toFixed(0)} deg)`);
});

test('no NaN and no stray intents in crowded, cornered and degenerate situations', () => {
  const setups = [
    { carrier: { x: 119.2, y: 0.4, vx: 0, vy: 0, attrs: AVG }, defenders: [{ x: 119.2, y: 0.4, attrs: AVG }] },
    { carrier: { x: 10.5, y: 53, vx: -3, vy: 3, attrs: AVG }, defenders: [{ x: 12, y: 52, attrs: AVG }, { x: 11, y: 50, attrs: AVG }] },
    { carrier: { x: 60, y: 26, vx: 0, vy: 0, attrs: rated(1) }, defenders: Array.from({ length: 9 }, (_, i) => ({ x: 60 + Math.cos(i) * 2, y: 26 + Math.sin(i) * 2, attrs: rated(99) })) },
    { returner: true, carrier: { x: 10.4, y: 26, vx: 0, vy: 0, attrs: rated(99) }, defenders: [{ x: 10.4, y: 26, attrs: AVG }] },
  ];
  for (const s of setups) {
    const w = scene(s);
    for (let k = 0; k < 240 && w.phase !== 'dead'; k++) {
      miniStep(w);
      assert.ok(allFinite(w));
      const it = w.players[w.scene.carrier].intent;
      assert.ok(it.tx >= 0 && it.tx <= FIELD.LENGTH, 'intent stays on the field lengthwise');
    }
    const p = chooseLane(w, w.scene.carrier, {});
    assert.ok(Number.isFinite(p.ang) && Number.isFinite(p.score) && Number.isFinite(p.gain));
  }
});

test('determinism: the same scene and seed give the same run, tick for tick', () => {
  const mk = () => scene({
    seed: 77,
    carrier: { x: 45, y: 20, vx: 2, vy: 8, attrs: rated(70, { agi: 90 }) },
    defenders: [{ x: 50, y: 16, vx: 0, vy: 7, attrs: AVG }, { x: 56, y: 30, vx: -3, vy: 0, attrs: AVG }, { x: 63, y: 22, attrs: AVG }, { x: 70, y: 34, attrs: AVG }],
    teammates: [{ x: 52, y: 27, attrs: AVG }],
  });
  const a = mk();
  const b = mk();
  // interleaved, so that module-level scratch cannot leak state between worlds
  for (let k = 0; k < 600 && (a.phase !== 'dead' || b.phase !== 'dead'); k++) {
    miniStep(a);
    miniStep(b);
    if (k % 20 === 0) assert.equal(JSON.stringify(a.players), JSON.stringify(b.players));
  }
  assert.equal(JSON.stringify(a.players), JSON.stringify(b.players));
  assert.equal(JSON.stringify(a.events), JSON.stringify(b.events));
  assert.equal(a.rng.s, b.rng.s);
  assert.deepEqual(a.dead, b.dead);
});

test('securing the catch: until the ball is tucked away he does not open up, and surer hands tuck it sooner', () => {
  const secureTicks = (cth) => {
    const w = scene({ carrier: { x: 50, y: 26, vx: 5, vy: 0, attrs: rated(70, { cth, cit: cth, ctc: cth }) } });
    const c = w.players[w.scene.carrier];
    let n = 0;
    for (let k = 0; k < 90; k++) {
      updateCarrier(w);
      if (c.intent.speed < c.d.maxSpeed - 1e-9) {
        assert.ok(Math.abs(c.intent.speed - c.d.maxSpeed * SECURE_SPEED_FRAC) < 1e-9);
        n++;
      }
      w.tick++;
    }
    return n;
  };
  const poor = secureTicks(40);
  const avg = secureTicks(70);
  const sure = secureTicks(99);
  assert.ok(poor > avg && avg > sure, `ticks to secure: ${poor} > ${avg} > ${sure}`);
  assert.ok(sure >= 3 && poor <= Math.round(CATCH_SECURE_SEC * 1.5 * 60) + 1, 'a fraction of a second either way');
  // an interception returner or a quarterback is not "securing a catch" by this rule only if he did not catch it
  const w = scene({ qb: true, carrier: { x: 48, y: 26, vx: 5, vy: 0, attrs: AVG } });
  runWithBall(w, w.qb.idx);
  assert.ok(Math.abs(w.players[w.qb.idx].intent.speed - w.players[w.qb.idx].d.maxSpeed) < 1e-9);
});
