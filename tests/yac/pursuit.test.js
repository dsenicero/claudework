// Pursuit geometry (src/sim/pursuit.js update / pursuitAngle / pursuitPoint / projectedContact): angle quality from
// pur / awr, leverage roles, the conservative last defender, the conversion delay, break-down, and the rule that a
// pursuer only ever works from his reaction-delayed picture of the carrier.

import test from 'node:test';
import assert from 'node:assert/strict';

import { FIELD, OFFENSE_COUNT } from '../../src/core/constants.js';
import { reactionTicks } from '../../src/sim/perception.js';
import {
  update as updatePursuit, pursuitAngle, pursuitPoint, projectedContact, carrierIdx,
  PURSUIT_SPEED_FRAC, LEAD_BASE, LEAD_GAIN, LAST_MIN_DEPTH, KEYED_DELAY_FRAC,
} from '../../src/sim/pursuit.js';
import { scene, miniStep, runScene, runStraight, rated, eventsOf, allFinite } from './helpers.js';

const DUMB = { noCarrier: true, carrierBrain: runStraight };

const AVG = rated(70);

// carrier running straight upfield at speed, with the perception history filled so everybody "sees" that motion
function warm(world, ticks, opts) {
  for (let i = 0; i < ticks; i++) miniStep(world, { ...DUMB, noPursuit: true, ...(opts || {}) });
  return world;
}

// A carrier crossing the field in +y; one pursuer straight downfield of him. Dumb carrier (keeps running).
function crossScene(defAttrs, seed) {
  return scene({
    seed: seed || 1,
    carrier: { x: 50, y: 16, vx: 0.5, vy: 8.5, attrs: AVG },
    defenders: [{ x: 58, y: 40, attrs: defAttrs }],
  });
}

test('pursuitAngle: a good pursuer leads the carrier, a poor one aims at the man', () => {
  const good = warm(crossScene(rated(70, { pur: 99, awr: 99 })), 40);
  const poor = warm(crossScene(rated(70, { pur: 15, awr: 15 })), 40);
  const g = pursuitAngle(good, good.scene.defenders[0], {});
  const p = pursuitAngle(poor, poor.scene.defenders[0], {});
  assert.ok(g && p);
  assert.ok(g.ok && p.ok, 'both have an intercept solution');
  assert.ok(g.lead > p.lead + 0.3, `lead fractions ${g.lead} vs ${p.lead}`);
  assert.equal(p.lead, Math.min(1, LEAD_BASE + LEAD_GAIN * poor.players[poor.scene.defenders[0]].d.pursuitAngleSkill));
  // the carrier is running toward +y: the aim point of the good pursuer is further along his path
  const cg = good.players[good.scene.carrier];
  const cp = poor.players[poor.scene.carrier];
  const leadG = g.y - cg.y;
  const leadP = p.y - cp.y;
  assert.ok(leadG > 0 && leadP > 0, 'both aim ahead of the carrier, not behind him');
  assert.ok(leadG > leadP + 1.5, `good leads by ${leadG.toFixed(2)} yd, poor by ${leadP.toFixed(2)} yd`);
});

test('poor pursuit ends up trailing: the good pursuer meets the carrier sooner and from in front', () => {
  let goodGain = 0;
  let poorGain = 0;
  let goodBehind = 0;
  let poorBehind = 0;
  const n = 10;
  for (let s = 1; s <= n; s++) {
    for (const kind of ['good', 'poor']) {
      const attrs = kind === 'good' ? rated(70, { pur: 99, awr: 99 }) : rated(70, { pur: 15, awr: 15 });
      // a carrier who simply keeps running up the field; the pursuer starts 22 yd downfield and 12 yd inside
      const w = scene({ seed: s, carrier: { x: 50, y: 10, vx: 8.5, vy: 0, attrs: AVG }, defenders: [{ x: 72, y: 22, attrs }] });
      let ticks = 0;
      while (w.phase !== 'dead' && ticks < 600 && w.events.length === 0) {
        miniStep(w, DUMB);
        ticks++;
      }
      const c = w.players[w.scene.carrier];
      const d = w.players[w.scene.defenders[0]];
      const behind = d.x < c.x ? 1 : 0; // at first contact: is the tackler chasing from behind?
      if (kind === 'good') {
        goodGain += c.x - 50;
        goodBehind += behind;
      } else {
        poorGain += c.x - 50;
        poorBehind += behind;
      }
    }
  }
  assert.ok(goodGain / n < poorGain / n - 2, `carrier gains ${(goodGain / n).toFixed(1)} vs good, ${(poorGain / n).toFixed(1)} vs poor pursuit`);
  assert.equal(goodBehind, 0, 'the good pursuer always gets there in front of the carrier');
  assert.ok(poorBehind >= n * 0.7, `the poor pursuer is trailing at contact in ${poorBehind}/${n}`);
});

test('pursuitPoint solves the intercept from the DELAYED picture of the carrier', () => {
  const w = warm(crossScene(AVG), 40);
  const di = w.scene.defenders[0];
  const ci = w.scene.carrier;
  const d = w.players[di];
  const c = w.players[ci];
  const pt = pursuitPoint(w, di, ci, {});
  assert.ok(pt.ok);
  assert.ok(pt.t > 0 && Number.isFinite(pt.t));
  // on the carrier's line, ahead of him
  assert.ok(pt.y > c.y, 'meeting point is ahead of the crosser');
  // the pursuer can get there in that time at his planning speed
  const run = Math.hypot(pt.x - d.x, pt.y - d.y);
  assert.ok(Math.abs(run - d.d.maxSpeed * PURSUIT_SPEED_FRAC * pt.t) < 0.05);

  // teleport the carrier: the solution must not change this tick (he has not seen it yet)
  const before = { ...pt };
  c.x += 6;
  c.y -= 9;
  const after = pursuitPoint(w, di, ci, {});
  assert.deepEqual({ x: after.x, y: after.y, t: after.t, ok: after.ok }, { x: before.x, y: before.y, t: before.t, ok: before.ok });
  const pa1 = pursuitAngle(w, di, {});
  assert.ok(Math.hypot(pa1.cx - (c.x - 6), pa1.cy - (c.y + 9)) < 3, 'he still believes the carrier is where he saw him');
});

test('pursuit converts only after the reaction delay; a defender already driving on the ball converts sooner', () => {
  const mk = (state) => scene({
    carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: AVG },
    defenders: [{ x: 62, y: 30, attrs: AVG, state }],
  });
  const zone = mk('zone');
  const keyed = mk('break_on_ball');
  const zi = zone.scene.defenders[0];
  const ki = keyed.scene.defenders[0];
  const rt = reactionTicks(zone.players[zi]);
  assert.ok(rt >= 6, `average reaction is a perceptible delay (${rt} ticks)`);
  let zoneAt = -1;
  let keyedAt = -1;
  for (let k = 0; k < 60; k++) {
    miniStep(zone, DUMB);
    miniStep(keyed, DUMB);
    if (zoneAt < 0 && zone.players[zi].state === 'pursue') zoneAt = k;
    if (keyedAt < 0 && keyed.players[ki].state === 'pursue') keyedAt = k;
  }
  assert.ok(zoneAt >= rt - 1, `zone defender converts after ${zoneAt} ticks (reaction ${rt})`);
  assert.ok(zoneAt <= rt + 14, 'but not much later than his reaction (plus the unseen penalty)');
  assert.ok(keyedAt >= 1, 'even a keyed defender is not instantaneous');
  assert.ok(keyedAt < zoneAt, `keyed ${keyedAt} < zone ${zoneAt}`);
  assert.ok(keyedAt <= Math.round(rt * KEYED_DELAY_FRAC) + 14);
});

test('slower reactions (rea) convert later', () => {
  const at = (rea) => {
    const w = scene({ carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: AVG }, defenders: [{ x: 62, y: 30, attrs: rated(70, { rea }) }] });
    const di = w.scene.defenders[0];
    for (let k = 0; k < 90; k++) {
      miniStep(w, DUMB);
      if (w.players[di].state === 'pursue') return k;
    }
    return 999;
  };
  assert.ok(at(99) < at(30), `${at(99)} vs ${at(30)}`);
});

test('the last defender takes a conservative angle: he keeps a cushion on the goal side', () => {
  // carrier breaking into the open; one underneath defender chasing, the deep safety 22 yd downfield
  const w = scene({
    carrier: { x: 50, y: 26, vx: 8.5, vy: 0, attrs: AVG },
    defenders: [
      { x: 72, y: 24, attrs: AVG }, // the deepest: last line
      { x: 54, y: 31, attrs: AVG }, // nearer the ball
    ],
  });
  warm(w, 40);
  const [deep, near] = w.scene.defenders;
  const c = w.players[w.scene.carrier];
  const pd = pursuitAngle(w, deep, {});
  const pn = pursuitAngle(w, near, {});
  assert.equal(pd.role, 'last');
  assert.notEqual(pn.role, 'last');
  assert.ok((w.players[deep].x - c.x) > LAST_MIN_DEPTH);
  // aggressive solution for the same man: the plain intercept point. The last defender aims deeper than that.
  const direct = pursuitPoint(w, deep, w.scene.carrier, {});
  assert.ok(pd.x > direct.x + 0.5, `last defender aims at x=${pd.x.toFixed(1)}, the direct intercept is x=${direct.x.toFixed(1)}`);
  assert.ok(pd.speed < w.players[deep].d.maxSpeed, 'and closes under control, not flat out');
  assert.ok(pn.speed >= w.players[near].d.maxSpeed * 0.99 || pn.breakdown, 'the nearer man goes flat out');

  // run it: the last man is never passed while he still has a cushion to give
  let minDepth = Infinity;
  for (let k = 0; k < 70 && w.phase !== 'dead'; k++) {
    miniStep(w, DUMB);
    const depth = w.players[deep].x - c.x;
    if (Math.hypot(w.players[deep].x - c.x, w.players[deep].y - c.y) > 2.5) minDepth = Math.min(minDepth, depth);
  }
  assert.ok(minDepth > 0, `the deep man stays on the goal side until contact (min depth ${minDepth.toFixed(2)})`);
});

test('with nobody else near the ball the deepest defender attacks instead of giving ground', () => {
  const w = scene({ carrier: { x: 50, y: 26, vx: 8.5, vy: 0, attrs: AVG }, defenders: [{ x: 70, y: 24, attrs: AVG }] });
  warm(w, 40);
  const pa = pursuitAngle(w, w.scene.defenders[0], {});
  assert.notEqual(pa.role, 'last', 'a lone defender is the nearest man too: he has to make the play');
});

test('leverage: the force player works to the outside shoulder, the inside pursuer stays inside-out', () => {
  // carrier running toward the +y sideline; one defender outside (toward that sideline), one inside
  const w = scene({
    carrier: { x: 50, y: 30, vx: 5, vy: 6.5, attrs: AVG },
    defenders: [
      { x: 58, y: 42, attrs: AVG }, // outside and downfield: force / contain
      { x: 57, y: 24, attrs: AVG }, // inside
      { x: 80, y: 30, attrs: AVG }, // deep
    ],
  });
  warm(w, 40);
  const [outside, inside] = w.scene.defenders;
  const po = pursuitAngle(w, outside, {});
  const pi = pursuitAngle(w, inside, {});
  assert.equal(po.role, 'force');
  assert.equal(pi.role, 'inside_out');
  // compare with the neutral solution (plain lead point): force is shaded OUTSIDE (+y), inside-out is shaded inside
  const direct = pursuitPoint(w, outside, w.scene.carrier, {});
  const lead = po.lead;
  const neutralY = po.cy + (direct.y - po.cy) * lead;
  assert.ok(po.y >= neutralY - 1e-9, 'force aims at or outside the carrier\'s path');
  const dIn = pursuitPoint(w, inside, w.scene.carrier, {});
  assert.ok(pi.y <= pi.cy + (dIn.y - pi.cy) + 1e-9 || !dIn.ok, 'the inside pursuer is shaded to his own (inside) side of the meeting point');

  // played out with a dumb carrier: the force player never ends up inside the carrier while he is still in front of him
  let crossed = false;
  const c = w.players[w.scene.carrier];
  for (let k = 0; k < 60 && w.phase !== 'dead'; k++) {
    miniStep(w, DUMB);
    const o = w.players[outside];
    if (o.x - c.x > 1.5 && o.y < c.y - 1.5 && w.events.length === 0) crossed = true;
  }
  assert.equal(crossed, false, 'contain is not lost to the inside');
});

test('break-down: a pursuer gathers himself when the carrier comes straight at him', () => {
  const w = scene({
    carrier: { x: 50, y: 26, vx: 8.5, vy: 0, attrs: AVG },
    defenders: [{ x: 66, y: 26, vx: -7, vy: 0, attrs: AVG }],
  });
  const di = w.scene.defenders[0];
  const d = w.players[di];
  let sawBreakdown = false;
  let speedAtContact = -1;
  let topSpeed = 0;
  for (let k = 0; k < 120 && w.phase !== 'dead'; k++) {
    miniStep(w, DUMB);
    if (w.events.length === 0) {
      const pa = pursuitAngle(w, di, {});
      if (pa && pa.breakdown) sawBreakdown = true;
      topSpeed = Math.max(topSpeed, d.speed);
      speedAtContact = d.speed;
    }
  }
  assert.ok(sawBreakdown, 'he broke down before contact');
  assert.ok(speedAtContact < topSpeed - 0.8, `he arrives under control (${speedAtContact.toFixed(1)} yd/s after a top of ${topSpeed.toFixed(1)})`);
  assert.ok(w.events.length > 0, 'and there is contact');
});

test('a carrier angling away is not a break-down situation: the pursuer keeps running', () => {
  const w = scene({
    carrier: { x: 50, y: 10, vx: 2, vy: 8.5, attrs: AVG },
    defenders: [{ x: 52, y: 4, vx: 0, vy: 8, attrs: AVG }],
  });
  warm(w, 5);
  for (let k = 0; k < 20; k++) miniStep(w, DUMB);
  const pa = pursuitAngle(w, w.scene.defenders[0], {});
  assert.equal(pa.breakdown, false);
  assert.ok(pa.speed >= w.players[w.scene.defenders[0]].d.maxSpeed * 0.99);
});

test('a defender who cannot run the carrier down but has him in front cuts him off instead of running downhill', () => {
  // fast crosser, slower linebacker 4 yd on the goal side and behind him laterally
  const w = scene({
    carrier: { x: 50, y: 26, vx: 1, vy: 10, attrs: rated(70, { spd: 99, acc: 99 }) },
    defenders: [{ x: 54, y: 22, attrs: rated(70, { spd: 40, acc: 40 }) }],
  });
  warm(w, 40);
  const di = w.scene.defenders[0];
  const d = w.players[di];
  const pa = pursuitAngle(w, di, {});
  assert.equal(pa.ok, false, 'no intercept solution against the faster man');
  assert.ok(pa.x >= d.x - 0.6, `he holds his depth (aim x ${pa.x.toFixed(1)} from ${d.x.toFixed(1)})`);
  assert.ok(pa.y > d.y + 1, 'and mirrors the carrier across the field');
});

test('engaged, stunned and downed players are not given pursuit intents', () => {
  const w = scene({
    carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: AVG },
    defenders: [{ x: 60, y: 30, attrs: AVG }, { x: 60, y: 22, attrs: AVG }, { x: 61, y: 26, attrs: AVG }],
  });
  const [a, b, c] = w.scene.defenders;
  w.players[a].engagedWith = 3;
  w.players[b].state = 'down';
  const ia = { ...w.players[a].intent };
  const ib = { ...w.players[b].intent };
  for (let k = 0; k < 50; k++) {
    w.tick++;
    updatePursuit(w);
  }
  assert.deepEqual(w.players[a].intent, ia);
  assert.deepEqual(w.players[b].intent, ib);
  assert.equal(w.players[b].state, 'down');
  assert.equal(w.players[c].state, 'pursue');
});

test('carrierIdx / pursuitAngle / projectedContact contracts', () => {
  const w = scene({ carrier: { x: 50, y: 26, vx: 8, vy: 0, attrs: AVG }, defenders: [{ x: 60, y: 27, attrs: AVG }, { x: 75, y: 20, attrs: AVG }] });
  warm(w, 30);
  assert.equal(carrierIdx(w), w.scene.carrier);
  assert.equal(pursuitAngle(w, w.scene.carrier, {}), null, 'no pursuit solution for the carrier himself');
  assert.equal(pursuitAngle(w, w.qb.idx, {}), null, 'nor for his team-mates');
  assert.equal(pursuitAngle(w, 99, {}), null);
  const pc = projectedContact(w, {});
  assert.equal(pc.ok, true);
  assert.equal(pc.idx, w.scene.defenders[0], 'the nearer free defender gets there first');
  assert.ok(pc.t > 0 && pc.t < 2);
  assert.ok(pc.x > w.players[w.scene.carrier].x, 'contact is projected ahead of a carrier running upfield');

  // side-effect free: no intents, states, events or random draws
  const snap = JSON.stringify({ p: w.players.map((p) => [p.intent, p.state, p.brain]), e: w.events.length, r: w.rng.s });
  for (const di of w.scene.defenders) pursuitAngle(w, di, {});
  projectedContact(w, {});
  pursuitPoint(w, w.scene.defenders[0], w.scene.carrier, {});
  assert.equal(JSON.stringify({ p: w.players.map((p) => [p.intent, p.state, p.brain]), e: w.events.length, r: w.rng.s }), snap);

  // nobody holds the ball
  w.ball.state = 'air';
  w.ball.carrier = -1;
  assert.equal(carrierIdx(w), -1);
  assert.equal(pursuitAngle(w, w.scene.defenders[0], {}), null);
  assert.equal(projectedContact(w, {}).ok, false);
  updatePursuit(w); // must be a no-op, not a crash
});

test('after an interception the offense pursues the returner and his team-mates block', () => {
  const w = scene({
    returner: true,
    carrier: { x: 70, y: 26, vx: -7, vy: 0, attrs: AVG },
    defenders: [{ x: 58, y: 24, attrs: AVG }, { x: 55, y: 30, attrs: AVG }], // offensive players in the way
    teammates: [{ x: 66, y: 25, attrs: AVG }], // a defender who can block
  });
  assert.ok(w.scene.carrier >= OFFENSE_COUNT);
  for (let k = 0; k < 45 && w.phase !== 'dead'; k++) miniStep(w);
  for (const i of w.scene.defenders) {
    assert.ok(i < OFFENSE_COUNT);
    assert.ok(['pursue', 'down'].includes(w.players[i].state) || w.players[i].stun > 0, `offensive player ${w.players[i].id} pursues (${w.players[i].state})`);
  }
  const blocker = w.players[w.scene.teammates[0]];
  assert.equal(blocker.state, 'block', 'the returner\'s team-mate stalk-blocks');
  const pa = pursuitAngle(w, w.scene.defenders[0], {});
  if (w.phase !== 'dead') assert.ok(pa && Number.isFinite(pa.x));
});

test('pursuit never produces NaN, even with degenerate geometry', () => {
  // defender exactly on top of the carrier's path, zero velocities, everybody on one spot near a corner
  const w = scene({
    carrier: { x: 109.5, y: 0.6, vx: 0, vy: 0, attrs: AVG },
    defenders: [{ x: 109.5, y: 0.6, attrs: AVG }, { x: 109.5, y: 0.6, attrs: AVG }, { x: 119.8, y: 53.2, attrs: AVG }],
  });
  for (let k = 0; k < 120 && w.phase !== 'dead'; k++) {
    miniStep(w);
    assert.ok(allFinite(w), `finite at step ${k}`);
  }
  const r = runScene(w, 300);
  assert.ok(['tackle', 'touchdown', 'out_of_bounds'].includes(r.reason), r.reason);
  assert.ok(FIELD.WIDTH > 0 && eventsOf(w, 'tackle').length <= 1);
});
