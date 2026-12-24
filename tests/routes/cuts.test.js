// The cut model: sharp cuts decelerate, plant and re-accelerate; round and speed cuts arc; route-running ratings
// decide how much speed and time a break costs; nobody ever changes direction instantly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import { plantTimeForCut } from '../../src/core/attributes.js';
import { turnRateAt, maxCornerSpeed } from '../../src/sim/kinematics.js';
import {
  routeWaypoints, routeBreaks, BREAK_MIN_ANGLE, ROUND_MAX_LEAD, SPEED_MAX_LEAD, PLANT_TECH_MAX, PLANT_TECH_MIN,
} from '../../src/sim/routeRunner.js';
import { receiver, route, routeWorld, trace, flatAttrs, firstTime, LOS } from './helpers.js';

const Y0 = 10;
const DEPTH = 15;

// A 15 yd dig: 90 degree break. Equal speed / acceleration for everybody; only the cutting ratings differ.
function runBreak(rating, cut = 'sharp', angleDy = 14, extra = {}) {
  const attrs = flatAttrs(75, { spd: 88, acc: 88, srr: rating, mrr: rating, drr: rating, cod: rating, agi: extra.agi ?? 75 });
  const p = receiver({ attrs, route: route([[DEPTH + 0.5, 0, cut], [DEPTH + 0.5 + (extra.dx2 ?? 0), angleDy]]), y: Y0, params: extra.params });
  const w = routeWorld([p], [], { params: extra.params });
  const tr = trace(w, p, 5.5);
  const b = routeBreaks(w, p.idx)[0];
  let min = Infinity;
  let minT = 0;
  for (const s of tr) {
    if (s.t > 1 && s.t < 4.5 && s.speed < min) {
      min = s.speed;
      minT = s.t;
    }
  }
  const tIn = firstTime(tr, (s) => s.x >= LOS + DEPTH - 4); // 4 yd before the break
  const tOut = firstTime(tr, (s) => s.y >= Y0 + 8); // 8 yd down the new leg
  let overshoot = 0;
  for (const s of tr) overshoot = Math.max(overshoot, s.x - (LOS + DEPTH));
  return { p, w, tr, b, min, minT, zone: tOut - tIn, tOut, overshoot, wp: routeWaypoints(w, p.idx)[0], ev: w.events.find((e) => e.type === 'route_break') };
}

test('integrity rule 3: a poor route runner (40) loses measurably more speed and time through a sharp 90 than an elite one (95)', () => {
  const elite = runBreak(95);
  const avg = runBreak(70);
  const poor = runBreak(40);
  // identical top speed: the difference is all in the break
  assert.equal(elite.p.d.maxSpeed, poor.p.d.maxSpeed);
  assert.ok(Math.abs(elite.b.speedIn - poor.b.speedIn) < 0.5, 'both arrive at about the same pace');
  // speed carried through the cut
  assert.ok(elite.min > avg.min + 0.2 && avg.min > poor.min + 0.2, `min speed ${elite.min.toFixed(2)} > ${avg.min.toFixed(2)} > ${poor.min.toFixed(2)}`);
  assert.ok(elite.min > poor.min + 0.8, 'elite carries at least 0.8 yd/s more through the break');
  assert.ok(elite.ev.data.speedOut > poor.ev.data.speedOut + 0.8, `speed out of the cut ${elite.ev.data.speedOut} vs ${poor.ev.data.speedOut}`);
  assert.ok(Math.abs(poor.ev.data.speedOut - poor.min) < 0.2, 'the event reports the speed he really had left');
  assert.ok(elite.ev.data.retention > poor.ev.data.retention + 0.1);
  // time through the break zone (4 yd before the cut to 8 yd after it)
  assert.ok(poor.zone > avg.zone + 0.04 && avg.zone > elite.zone + 0.04, `zone time ${elite.zone.toFixed(2)} < ${avg.zone.toFixed(2)} < ${poor.zone.toFixed(2)}`);
  assert.ok(poor.zone - elite.zone > 0.15, `the poor route runner loses ${(poor.zone - elite.zone).toFixed(2)} s more`);
  // which is separation: where each of them is when the elite one is 8 yd into his break
  const at = poor.tr.find((s) => s.t >= elite.tOut);
  assert.ok(Y0 + 8 - at.y > 1.0, `the elite runner is ${(Y0 + 8 - at.y).toFixed(1)} yd further along at the same moment`);
  // the plant itself is longer for the poor one
  assert.ok(poor.wp.plantSec > elite.wp.plantSec + 0.08);
  // plant = derived plant time for a 90 degree cut x technique (PLANT_TECH_MAX .. PLANT_TECH_MIN by cut skill)
  const tech = (r) => PLANT_TECH_MAX + (PLANT_TECH_MIN - PLANT_TECH_MAX) * r.p.d.cutSkillMedium;
  for (const r of [elite, avg, poor]) assert.ok(Math.abs(r.wp.plantSec - plantTimeForCut(r.p.d.plantTime, Math.PI / 2) * tech(r)) < 1e-9);
});

test('each route-running rating governs its own depth class, and COD matters at every depth', () => {
  const zoneTime = (depth, over) => {
    const attrs = flatAttrs(70, { spd: 88, acc: 88, ...over });
    const p = receiver({ attrs, route: route([[depth + 0.5, 0, 'sharp'], [depth + 0.5, 14]]), y: Y0 });
    const w = routeWorld([p]);
    const tr = trace(w, p, 6.5);
    return { t: firstTime(tr, (s) => s.y >= Y0 + 8), cls: routeWaypoints(w, p.idx)[0].depthClass };
  };
  const cases = [[5, 'srr', 'short'], [12, 'mrr', 'medium'], [20, 'drr', 'deep']];
  for (const [depth, key, cls] of cases) {
    const hi = zoneTime(depth, { [key]: 99 });
    const lo = zoneTime(depth, { [key]: 30 });
    assert.equal(hi.cls, cls);
    assert.ok(lo.t - hi.t > 0.04, `${key} at ${depth} yd: ${lo.t.toFixed(2)} vs ${hi.t.toFixed(2)}`);
    for (const other of ['srr', 'mrr', 'drr']) {
      if (other === key) continue;
      const base = zoneTime(depth, {});
      const off = zoneTime(depth, { [other]: 30 });
      assert.equal(off.t, base.t, `${other} does not matter at ${depth} yd`);
    }
    const codHi = zoneTime(depth, { cod: 99 });
    const codLo = zoneTime(depth, { cod: 30 });
    assert.ok(codLo.t - codHi.t > 0.08, `cod at ${depth} yd`);
  }
});

test('a sharp cut decelerates BEFORE the break: the speed minimum sits at the break, after a real braking phase', () => {
  for (const rating of [40, 70, 95]) {
    const r = runBreak(rating);
    const breakT = r.b.tick * DT;
    assert.ok(Math.abs(r.minT - breakT) < 0.4, `speed minimum at ${r.minT.toFixed(2)} s, break at ${breakT.toFixed(2)} s`);
    // he was near top speed a second earlier and has shed more than half of it by the cut
    const peak = Math.max(...r.tr.filter((s) => s.t < breakT).map((s) => s.speed));
    assert.ok(peak > 0.9 * r.p.d.maxSpeed);
    assert.ok(r.min < 0.6 * peak, `carried ${(r.min / peak).toFixed(2)} of his speed`);
    // the braking is physical: never more than his deceleration (plus rounding)
    for (let i = 1; i < r.tr.length; i++) {
      const dv = r.tr[i - 1].speed - r.tr[i].speed;
      assert.ok(dv <= r.p.d.decel * DT + 1e-6, `decelerated ${(dv / DT).toFixed(1)} yd/s^2 (limit ${r.p.d.decel.toFixed(1)})`);
    }
    // braking started well before the break point
    const startBrake = firstTime(r.tr, (s) => s.t > 1 && s.speed < peak - 0.3);
    assert.ok(breakT - startBrake > 0.25, `he started braking ${(breakT - startBrake).toFixed(2)} s before the cut`);
    // he reached the break point at the planned cut speed (then the plant bleeds a little more, by technique)
    const atCut = r.tr[r.b.tick - 1].speed;
    assert.ok(Math.abs(atCut - r.wp.vCut) < 0.15, `at the cut ${atCut.toFixed(2)} vs planned ${r.wp.vCut.toFixed(2)}`);
    assert.ok(r.min <= r.wp.vCut + 1e-6 && r.min > 0.45 * r.wp.vCut);
    assert.ok(r.wp.vCut <= maxCornerSpeed(r.p, Math.PI / 2, 'medium') + 1e-9);
    assert.ok(r.wp.vCut <= r.p.d.maxSpeed * r.p.d.cutSpeedRetention(Math.PI / 2, 'medium') + 1e-9);
    // then he re-accelerates
    const later = r.tr.find((s) => s.t >= breakT + 1.2);
    assert.ok(later.speed > r.min + 3, 're-acceleration out of the break');
  }
});

test('no instantaneous direction change: velocity and body turn within the kinematic limits every tick, for every cut type', () => {
  for (const cut of ['sharp', 'round', 'speed']) {
    for (const [dy, dx2] of [[14, 0], [-14, 0], [8, -8], [10, 10]]) {
      const r = runBreak(80, cut, dy, { dx2 });
      let maxTurn = 0;
      for (let i = 1; i < r.tr.length; i++) {
        const a = r.tr[i - 1];
        const b = r.tr[i];
        if (a.speed > 0.35 && b.speed > 0.35) {
          let dth = Math.atan2(b.vy, b.vx) - Math.atan2(a.vy, a.vx);
          dth = Math.abs(Math.atan2(Math.sin(dth), Math.cos(dth)));
          const limit = turnRateAt(r.p, a.speed) * DT;
          assert.ok(dth <= limit + 1e-6, `${cut}: velocity turned ${(dth / DT).toFixed(2)} rad/s at ${a.speed.toFixed(1)} yd/s (limit ${(limit / DT).toFixed(2)})`);
          if (dth > maxTurn) maxTurn = dth;
        }
        let dh = b.heading - a.heading;
        dh = Math.abs(Math.atan2(Math.sin(dh), Math.cos(dh)));
        assert.ok(dh <= r.p.d.maxTurnRate * DT + 1e-6, 'body turn rate');
        assert.ok(Math.hypot(b.x - a.x, b.y - a.y) <= r.p.d.maxSpeed * DT + 1e-6, 'no teleport');
      }
      assert.ok(maxTurn < 0.35, `largest velocity turn in one tick ${(maxTurn * 180 / Math.PI).toFixed(1)} degrees`);
      // and at full speed the turn is far slower than a 90 degree flip: a 90 degree turn takes many ticks
      const b0 = r.b.tick;
      const dirAt = (k) => Math.atan2(r.tr[k].vy, r.tr[k].vx);
      const target = Math.atan2(dy, dx2);
      let k = b0;
      while (k < r.tr.length - 1 && Math.abs(Math.atan2(Math.sin(dirAt(k) - target), Math.cos(dirAt(k) - target))) > 0.15) k++;
      assert.ok(k - b0 >= 8, `${cut}: the turn took ${k - b0} ticks`);
    }
  }
});

test('round vs sharp vs speed: a higher speed profile through the break on a wider arc that drifts inside the drawn corner', () => {
  const sharp = runBreak(80, 'sharp');
  const round = runBreak(80, 'round');
  const speed = runBreak(80, 'speed');
  assert.ok(round.min > sharp.min + 0.15, `round carries ${round.min.toFixed(2)} vs sharp ${sharp.min.toFixed(2)}`);
  assert.ok(speed.min > round.min + 0.5, `speed cut carries ${speed.min.toFixed(2)} vs round ${round.min.toFixed(2)}`);
  assert.ok(speed.tOut < round.tOut && round.tOut < sharp.tOut, `time to 8 yd past the break: ${speed.tOut.toFixed(2)} < ${round.tOut.toFixed(2)} < ${sharp.tOut.toFixed(2)}`);
  // no plant on an arc
  assert.equal(round.wp.plantSec, 0);
  assert.ok(sharp.wp.plantSec > 0);
  assert.ok(round.wp.lead > 0.5 && round.wp.lead <= ROUND_MAX_LEAD + 1e-9);
  assert.ok(speed.wp.lead > round.wp.lead && speed.wp.lead <= SPEED_MAX_LEAD + 1e-9);
  assert.equal(sharp.wp.lead, 0);
  // geometry: the sharp cut goes to the corner; the arcs cut inside it (closest approach to the drawn corner)
  const miss = (r) => Math.min(...r.tr.map((s) => Math.hypot(s.x - (LOS + DEPTH), s.y - Y0)));
  assert.ok(miss(sharp) < 0.35, `sharp passes ${miss(sharp).toFixed(2)} yd from the corner`);
  assert.ok(miss(round) > 0.4 && miss(round) < 1.6, `round drifts ${miss(round).toFixed(2)} yd inside`);
  assert.ok(miss(speed) > miss(round), `speed cut drifts more (${miss(speed).toFixed(2)} yd)`);
  // the arcs never overshoot the stem depth; the sharp cut's momentum carries him a little past it
  assert.ok(round.overshoot < 0.15 && speed.overshoot < 0.15);
  assert.ok(sharp.overshoot > 0.3 && sharp.overshoot < 2);
  // every type ends up on the new leg
  for (const r of [sharp, round, speed]) {
    const last = r.tr[r.tr.length - 1];
    assert.ok(Math.abs(last.x - (LOS + DEPTH)) < 0.6, `back on the line of the dig (${(last.x - LOS - DEPTH).toFixed(2)})`);
    assert.equal(r.ev.data.cut, r.wp.cut);
  }
  // route running still matters on a round cut
  assert.ok(runBreak(95, 'round').min > runBreak(40, 'round').min + 0.25);
});

test('sharper angles cost more; shallow bends below the break threshold cost nothing and log nothing', () => {
  const at = (dx2, dy) => runBreak(80, 'sharp', dy, { dx2 });
  const a45 = at(10, 10);
  const a90 = at(0, 14);
  const a135 = at(-8, 8);
  assert.ok(a45.wp.vCut > a90.wp.vCut && a90.wp.vCut > a135.wp.vCut);
  assert.ok(a45.min > a90.min + 0.5 && a90.min > a135.min + 0.3, `${a45.min.toFixed(2)} > ${a90.min.toFixed(2)} > ${a135.min.toFixed(2)}`);
  assert.ok(a45.wp.plantSec < a90.wp.plantSec && a90.wp.plantSec < a135.wp.plantSec);
  assert.equal(a45.ev.data.angleDeg, 45);
  assert.equal(a135.ev.data.angleDeg, 135);
  // a 6 degree bend
  const p = receiver({ attrs: flatAttrs(80), route: route([[10, 0, 'sharp'], [25, 1.5]]), y: Y0 });
  const w = routeWorld([p]);
  assert.ok(routeWaypoints(w, p.idx)[0].turn < BREAK_MIN_ANGLE);
  const tr = trace(w, p, 3.2);
  assert.equal(w.events.filter((e) => e.type === 'route_break').length, 0);
  assert.equal(routeBreaks(w, p.idx).length, 0);
  for (let i = 1; i < tr.length; i++) if (tr[i].t > 0.3 && tr[i].x < LOS + 22) assert.ok(tr[i].speed >= tr[i - 1].speed - 1e-9, 'never slowed');
});

test('the routeBreakPenalty slider is live: 0 = free cuts, 2 = heavier loss', () => {
  const free = runBreak(60, 'sharp', 14, { params: { routeBreakPenalty: 0 } });
  const base = runBreak(60, 'sharp', 14, {});
  const heavy = runBreak(60, 'sharp', 14, { params: { routeBreakPenalty: 2 } });
  assert.ok(free.wp.vCut > base.wp.vCut && base.wp.vCut > heavy.wp.vCut);
  assert.ok(free.tOut < base.tOut && base.tOut < heavy.tOut, `${free.tOut.toFixed(2)} < ${base.tOut.toFixed(2)} < ${heavy.tOut.toFixed(2)}`);
  assert.equal(free.wp.plantSec, 0);
});

test('break telemetry is kept in brain.rr.breaks and survives JSON', () => {
  const p = receiver({ attrs: flatAttrs(80), route: route([[8, 0, 'sharp'], [8, 6, 'round'], [16, 12, 'speed'], [30, 12]]), y: Y0 });
  const w = routeWorld([p]);
  const tr = trace(w, p, 6);
  const breaks = routeBreaks(w, p.idx);
  assert.equal(breaks.length, 3);
  assert.deepEqual(breaks.map((b) => b.cut), ['sharp', 'round', 'speed']);
  assert.deepEqual(breaks.map((b) => b.leg), [0, 1, 2]);
  const evs = w.events.filter((e) => e.type === 'route_break');
  assert.equal(evs.length, 3);
  for (let i = 0; i < 3; i++) {
    const b = breaks[i];
    assert.equal(evs[i].tick, b.pushTick);
    assert.ok(b.pushTick >= b.tick);
    assert.equal(evs[i].data.speedIn, b.speedIn);
    assert.equal(evs[i].data.speedOut, b.speedOut);
    assert.ok(b.outTick > b.tick, 'the drive out of the break was timed');
    assert.ok(b.minSpeed <= b.speedOut + 1e-9);
    assert.ok(b.exitSpeed > 0);
    assert.ok(i === 0 || b.tick > breaks[i - 1].tick);
    assert.match(evs[i].text, /degrees at/);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(p.brain)), p.brain, 'brain is plain JSON');
  assert.ok(tr.some((s) => s.state === 'break') && tr.some((s) => s.state === 'route'));
  assert.ok(tr.some((s) => s.phase === 'plant') && tr.some((s) => s.phase === 'arc'));
});
