// SIMULATION INTEGRITY RULE 1 (SPEC section 16):
//   "Increasing route depth must generally increase route development time."
//
// How the rule is proven: the SAME receiver (same ratings, same seed, hence the same per-play variance) runs the same
// route template at four depths. A route has "developed" when the receiver has made his break, so we time the break
// two independent ways:
//   (1) the route runner's own public `route_break` event (the timestamp the decision log and the QB timing use), and
//   (2) pure geometry from the physical trace: the first tick on which he has left his vertical stem by 1.5 yd.
// A simulator in which routes are animations of fixed length, or in which the break is triggered by a clock rather than
// by the receiver physically covering the ground, cannot make both clocks grow with every extra 4 yd of stem.
// "Roughly proportional" is checked against plain physics: 4 more yards of stem at 8-11 yd/s is 0.36-0.5 s, so every
// 4 yd step must add between 0.25 s and 0.85 s, and the break must physically happen near the drawn depth.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, defaultPlay, slowQb, routeLab, withRoute, trace, seedList, firstTick, eventTick, cleanRouteTick, mean, fmt,
} from './helpers.js';

const DEPTHS = [8, 12, 16, 20];
const SEEDS = seedList(12, 1100);

// The demo offence (Shotgun Trips Right vs Nickel Cover 3) as a "route lab": the measured receiver wears an ineligible
// number and everybody else stays in to block, so the quarterback has no throw and the route can develop (a completed
// pass to a team-mate legitimately ends everybody's route). Every sample is still gated on the ball being held and the
// quarterback not having scrambled (cleanRouteTick).
const BASE = slowQb(defaultPlay());

/** Break timing of `id` running `template` at `depth`: { eventTick, geoTick, depthAtEvent, valid }. */
function breakTiming(id, template, depth, seed, lateralSign) {
  const play = routeLab(withRoute(BASE, id, template, { depth }), [id]);
  const t = trace(play, seed, [id], 4.5);
  const s = t.tr[id];
  const y0 = s.y[0];
  const geoTick = firstTick(0, t.n - 1, (k) => (s.y[k] - y0) * lateralSign > 1.5);
  // The break of interest is the big direction change (the stem itself may log small speed cuts).
  const ev = t.events.find((e) => e.type === 'route_break' && e.actor === id && e.data && e.data.angleDeg >= 45);
  return {
    eventTick: ev ? ev.tick : -1,
    depthAtEvent: ev ? s.x[ev.tick] - t.losX : NaN,
    geoTick,
    // the break was made running the route, not chasing a ball thrown to him
    valid: cleanRouteTick(t, geoTick, id),
    anyBreakEvent: eventTick(t.events, 'route_break', (e) => e.actor === id) >= 0,
  };
}

test('rule 1: a dig breaks later for every extra 4 yd of depth (route_break event AND physical trace), every seed', (t) => {
  // Z is the outside receiver to the right (y below the ball), so his dig breaks toward +y.
  const perDepthEvent = DEPTHS.map(() => []);
  const perDepthGeo = DEPTHS.map(() => []);
  let validSeeds = 0;
  for (const seed of SEEDS) {
    const rows = DEPTHS.map((d) => breakTiming('Z', 'dig', d, seed, +1));
    if (!rows.every((r) => r.valid)) continue; // the quarterback scrambled / got rid of the ball before a break: not a clean sample
    for (const r of rows) assert.ok(r.anyBreakEvent, `seed ${seed}: the route runner must log a route_break event for the dig`);
    for (const r of rows) assert.ok(r.eventTick >= 0, `seed ${seed}: the 90-degree dig break must be logged as a route_break of >= 45 degrees`);
    validSeeds++;
    for (let i = 0; i < rows.length; i++) {
      perDepthEvent[i].push(rows[i].eventTick);
      perDepthGeo[i].push(rows[i].geoTick);
      // The break is a physical event: it happens where the route is drawn (within 2.5 yd of the nominal depth).
      assert.ok(Math.abs(rows[i].depthAtEvent - DEPTHS[i]) <= 2.5,
        `seed ${seed}: the ${DEPTHS[i]} yd dig logged its break ${fmt(rows[i].depthAtEvent)} yd downfield`);
      if (i > 0) {
        const dEv = (rows[i].eventTick - rows[i - 1].eventTick) * DT;
        const dGeo = (rows[i].geoTick - rows[i - 1].geoTick) * DT;
        assert.ok(dEv > 0, `seed ${seed}: break event of the ${DEPTHS[i]} yd dig (tick ${rows[i].eventTick}) is not later than the ${DEPTHS[i - 1]} yd dig (tick ${rows[i - 1].eventTick})`);
        assert.ok(dGeo > 0, `seed ${seed}: physical break of the ${DEPTHS[i]} yd dig is not later than the ${DEPTHS[i - 1]} yd dig`);
        // Roughly proportional: 4 more yards cost 0.25..0.85 s (running speed 8-11 yd/s plus braking into the cut).
        assert.ok(dEv >= 0.25 && dEv <= 0.85, `seed ${seed}: +4 yd of depth (${DEPTHS[i - 1]} -> ${DEPTHS[i]}) changed the break time by ${fmt(dEv)} s; expected 0.25..0.85 s`);
        assert.ok(dGeo >= 0.25 && dGeo <= 0.85, `seed ${seed}: +4 yd of depth (${DEPTHS[i - 1]} -> ${DEPTHS[i]}) changed the physical break by ${fmt(dGeo)} s; expected 0.25..0.85 s`);
      }
    }
  }
  assert.ok(validSeeds >= SEEDS.length * 0.75, `only ${validSeeds}/${SEEDS.length} seeds gave a clean sample of all four digs (ball not thrown to the receiver before his break)`);
  t.diagnostic(`dig break time by depth ${DEPTHS.join('/')} yd: event ${perDepthEvent.map((a) => fmt(mean(a) * DT)).join(' / ')} s, physical ${perDepthGeo.map((a) => fmt(mean(a) * DT)).join(' / ')} s (${validSeeds} seeds)`);
  // 12 more yards of stem (8 -> 20) is at least a full second of development on average.
  const span = (mean(perDepthEvent[3]) - mean(perDepthEvent[0])) * DT;
  assert.ok(span >= 1.0 && span <= 2.2, `8 yd -> 20 yd dig changed the mean break time by ${fmt(span)} s; expected 1.0..2.2 s`);
});

test('rule 1: the same holds for other routes and another receiver (out by the slot, curl by the split end)', (t) => {
  // Not a property of one template: an out by the slot receiver H (breaks toward the right sideline, -y) and a
  // curl by X (who comes back toward the quarterback: timed by the moment his downfield velocity reverses).
  const seeds = SEEDS.slice(0, 6);
  const outDepths = [5, 10, 15];
  const curlDepths = [8, 12, 16];
  let outOk = 0;
  let curlOk = 0;
  const outMeans = outDepths.map(() => []);
  const curlMeans = curlDepths.map(() => []);
  for (const seed of seeds) {
    const outs = outDepths.map((d) => breakTiming('H', 'out', d, seed, -1));
    if (outs.every((r) => r.valid)) {
      outOk++;
      for (let i = 0; i < outs.length; i++) {
        outMeans[i].push(outs[i].geoTick);
        if (i > 0) assert.ok(outs[i].geoTick > outs[i - 1].geoTick, `seed ${seed}: the ${outDepths[i]} yd out did not break later than the ${outDepths[i - 1]} yd out`);
      }
    }
    const curls = curlDepths.map((d) => {
      const play = routeLab(withRoute(BASE, 'X', 'curl', { depth: d }), ['X']);
      const tr = trace(play, seed, ['X'], 4.5);
      const s = tr.tr.X;
      // top of the curl: first tick, after he has got going, on which he no longer gains ground
      const turn = firstTick(20, tr.n - 1, (k) => s.vx[k] <= 0.5 && s.x[k] - tr.losX > 3);
      return { turn, valid: cleanRouteTick(tr, turn, 'X'), top: turn >= 0 ? s.x[turn] - tr.losX : NaN };
    });
    if (curls.every((r) => r.valid)) {
      curlOk++;
      for (let i = 0; i < curls.length; i++) {
        curlMeans[i].push(curls[i].turn);
        if (i > 0) {
          assert.ok(curls[i].turn > curls[i - 1].turn, `seed ${seed}: the ${curlDepths[i]} yd curl did not turn later than the ${curlDepths[i - 1]} yd curl`);
          assert.ok(curls[i].top > curls[i - 1].top + 2, `seed ${seed}: the ${curlDepths[i]} yd curl topped out at ${fmt(curls[i].top)} yd, the ${curlDepths[i - 1]} yd curl at ${fmt(curls[i - 1].top)} yd`);
        }
      }
    }
  }
  assert.ok(outOk >= 4, `only ${outOk}/${seeds.length} seeds gave a clean sample of the out routes`);
  assert.ok(curlOk >= 4, `only ${curlOk}/${seeds.length} seeds gave a clean sample of the curl routes`);
  t.diagnostic(`out ${outDepths.join('/')} yd breaks at ${outMeans.map((a) => fmt(mean(a) * DT)).join(' / ')} s; curl ${curlDepths.join('/')} yd turns at ${curlMeans.map((a) => fmt(mean(a) * DT)).join(' / ')} s`);
});
