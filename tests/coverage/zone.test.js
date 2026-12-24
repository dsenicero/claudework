// Zone coverage (SPEC section 5): drops to the landmark, zone discipline against PERCEIVED threats, reading the
// quarterback, exchanges, Tampa-2 vs Cover-2 MIKE, robber, spy, simulated pressure. Synthetic worlds + real plays.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import { makeZone, ZONE_IDS, customRectZone, customPolyZone } from '../../src/defense/zones.js';
import { currentResponsibility, describeDefender, threatsInZone, isCoverageDefender, coverageTargetIdx } from '../../src/sim/coverageBrain.js';
import { createWorld, step } from '../../src/sim/engine.js';
import { buildPlay } from '../../src/offense/playbuilder.js';
import { buildWorld, run, tick, P, LOS, BALL_Y, eventsOf } from './helpers.js';

const NO_ERRORS = { mentalErrorScale: 0, defCommErrorRate: 0, perceptionNoise: 0 };
const QUIET = { ...NO_ERRORS, zoneBreakAggression: 0 }; // no lean toward the quarterback's eyes: pure landmark play
const CTX = { ballY: BALL_Y, losX: LOS };
const zone = (id) => makeZone(id, CTX);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test('every zone id: the defender drops to his landmark with zone technique and eyes on the quarterback', () => {
  const zones = ZONE_IDS.filter((id) => id !== 'custom').map((id) => [id, zone(id)]);
  zones.push(['custom rect', customRectZone({ dx: 8, dy: -6, width: 8, depth: 6 })]);
  zones.push(['custom poly', customPolyZone([{ dx: 4, dy: 2 }, { dx: 12, dy: 2 }, { dx: 12, dy: 12 }, { dx: 4, dy: 9 }])]);
  for (const [id, z] of zones) {
    const deep = z.landmark.dx >= 13;
    const w = buildWorld({
      params: QUIET,
      defenders: [{ id: 'D', pos: deep ? 'S' : 'ILB', x: LOS + (deep ? 11 : 4.5), y: BALL_Y + z.landmark.dy * 0.6, rating: 75, assignment: z }],
    });
    const d = P(w, 'D');
    const modes = new Set();
    let arrive = -1;
    run(w, 4.5, (wd) => {
      modes.add(d.intent.mode);
      if (arrive < 0 && Math.hypot(d.x - LOS - z.landmark.dx, d.y - BALL_Y - z.landmark.dy) < 0.75) arrive = wd.tick * DT;
    });
    const err = Math.hypot(d.x - LOS - z.landmark.dx, d.y - BALL_Y - z.landmark.dy);
    assert.ok(err < 0.5, `${id}: ${err.toFixed(2)} yd from the landmark at 4.5 s`);
    assert.ok(arrive > 0 && arrive < 4, `${id}: arrived at ${arrive.toFixed(2)} s`);
    assert.equal(d.state, 'zone', id);
    assert.equal(d.brain.lookAt, 'ball', `${id}: zone eyes are on the quarterback`);
    assert.ok(d.speed < 0.3, `${id}: settled, not orbiting (${d.speed.toFixed(2)} yd/s)`);
    assert.ok(modes.has('backpedal') || modes.has('shuffle') || modes.has('run'), id);
    const r = currentResponsibility(w, d.idx);
    assert.equal(r.kind, 'zone');
    assert.equal(r.zone, z.zone);
    assert.equal(r.receiverIdx, -1);
    assert.equal(coverageTargetIdx(w, d), -1);
    assert.ok(isCoverageDefender(d));
    assert.match(describeDefender(w, d.idx), /^D is playing the .+, eyes on the quarterback/);
  }
});

test('zone technique: a short drop straight back is a backpedal, a long one is a turn-and-run; linebackers read before they drop', () => {
  const w = buildWorld({
    params: QUIET,
    defenders: [
      { id: 'FS', pos: 'S', x: LOS + 12, y: BALL_Y, rating: 75, assignment: zone('deep_third_M') },
      { id: 'MIKE', pos: 'ILB', x: LOS + 4.5, y: BALL_Y, rating: 75, assignment: zone('tampa_middle') },
      { id: 'WILL', pos: 'ILB', x: LOS + 4.5, y: BALL_Y + 4, rating: 75, attrs: { prc: 25, awr: 25 }, assignment: zone('hook_L') },
      { id: 'SAM', pos: 'ILB', x: LOS + 4.5, y: BALL_Y - 4, rating: 75, attrs: { prc: 99, awr: 99 }, assignment: zone('hook_R') },
    ],
  });
  const seen = { FS: new Set(), MIKE: new Set() };
  const firstMove = { WILL: -1, SAM: -1 };
  run(w, 2, (wd) => {
    seen.FS.add(P(wd, 'FS').intent.mode);
    seen.MIKE.add(P(wd, 'MIKE').intent.mode);
    for (const id of ['WILL', 'SAM']) if (firstMove[id] < 0 && P(wd, id).speed > 0.5) firstMove[id] = wd.tick;
  });
  assert.ok(seen.FS.has('backpedal'), 'the deep safety backpedals to his landmark');
  assert.ok(seen.MIKE.has('run'), 'the Tampa MIKE turns and runs');
  assert.ok(firstMove.SAM > 0 && firstMove.WILL > firstMove.SAM + 3, `late recognition = late drop: ${firstMove.WILL} vs ${firstMove.SAM}`);
});

// ---- Tampa 2 vs Cover 2 (integrity rule 5)

function mikeWorld(zoneId, seam) {
  return buildWorld({
    params: NO_ERRORS,
    receivers: seam ? [{ id: 'Y', pos: 'TE', x: LOS, y: BALL_Y - 5, rating: 75, attrs: { spd: 80 }, path: [{ x: LOS + 60, y: BALL_Y - 3 }] }] : [],
    defenders: [{ id: 'MIKE', pos: 'ILB', x: LOS + 4.5, y: BALL_Y, rating: 78, attrs: { spd: 80 }, assignment: zone(zoneId) }],
  });
}

test('Tampa-2 MIKE runs the deep middle pole; the Cover-2 MIKE sits in the middle hook (synthetic)', () => {
  const depthAt = (zoneId, seam) => {
    const w = mikeWorld(zoneId, seam);
    let max25 = 0;
    run(w, 4, (wd) => { if (wd.tick <= 150) max25 = Math.max(max25, P(wd, 'MIKE').x - LOS); });
    return { max25, end: P(w, 'MIKE').x - LOS, w };
  };
  const tampa = depthAt('tampa_middle', false);
  const cover2 = depthAt('middle_hook', false);
  assert.ok(tampa.max25 >= cover2.max25 + 6, `depth at 2.5 s: Tampa ${tampa.max25.toFixed(1)} vs Cover 2 ${cover2.max25.toFixed(1)}`);
  assert.ok(tampa.end >= 18 && tampa.end <= 22.5, `Tampa MIKE ends at ${tampa.end.toFixed(1)} yd`);
  assert.ok(cover2.end >= 9.5 && cover2.end <= 12.5, `Cover-2 MIKE ends at ${cover2.end.toFixed(1)} yd`);
  // carrying a vertical #3 / seam: he stays over the top of it
  const carry = mikeWorld('tampa_middle', true);
  let minOver = Infinity;
  run(carry, 3.6, (wd) => { if (wd.tick > 30) minOver = Math.min(minOver, P(wd, 'MIKE').x - P(wd, 'Y').x); });
  assert.ok(minOver > 0.5, `the Tampa MIKE stays over the seam (min ${minOver.toFixed(2)} yd on top)`);
  assert.ok(Math.abs(P(carry, 'MIKE').y - P(carry, 'Y').y) < 4, 'and close to it laterally');
  assert.ok(P(carry, 'MIKE').x - LOS > tampa.end, 'deeper than the bare landmark when he has to carry the seam');
  assert.match(describeDefender(carry, P(carry, 'MIKE').idx), /tampa.*relating to Y/i);
  // the Cover-2 MIKE lets the same seam go by: it is the safeties'
  const sit = mikeWorld('middle_hook', true);
  run(sit, 3.6);
  assert.ok(P(sit, 'Y').x - P(sit, 'MIKE').x > 6, 'the Cover-2 MIKE does not carry the seam');
  assert.ok(P(sit, 'MIKE').x - LOS < 14.5);
});

function realPlay(coverageId, seed = 11, conceptId = 'dagger') {
  return buildPlay({ formationId: 'gun_trips_r', personnel: '11', conceptId, defense: { personnel: 'nickel', frontId: 'over', coverageId }, seed });
}

test('Tampa-2 MIKE is at least 6 yd deeper than the Cover-2 MIKE at 2.5 s on the same real play', () => {
  for (const [concept, seed] of [['dagger', 11], ['four_verticals', 5], ['stick', 3]]) {
    const maxDepth = (coverageId) => {
      const w = createWorld(realPlay(coverageId, seed, concept), { seed, record: false });
      const mike = w.players[w.byId.MIKE];
      let max = -Infinity;
      const end = w.snapTick + 150;
      while (w.tick <= end && w.phase !== 'dead') {
        step(w);
        if (w.phase === 'live' || w.phase === 'ball_in_air') max = Math.max(max, mike.x - w.losX);
      }
      return { max, t: (w.tick - w.snapTick) * DT, zone: mike.assignment.zone };
    };
    const tampa = maxDepth('tampa2');
    const cover2 = maxDepth('cover2');
    assert.equal(tampa.zone, 'tampa_middle');
    assert.equal(cover2.zone, 'middle_hook');
    assert.ok(tampa.max >= cover2.max + 6, `${concept}: Tampa MIKE ${tampa.max.toFixed(1)} yd vs Cover-2 MIKE ${cover2.max.toFixed(1)} yd (${tampa.t.toFixed(2)} s / ${cover2.t.toFixed(2)} s)`);
  }
});

// ---- deep zones

test('Cover-3 deep-third corner stays over the top of a vertical; an empty deep zone overlaps toward the nearest vertical', () => {
  const w = buildWorld({
    params: NO_ERRORS,
    receivers: [{ id: 'X', x: LOS, y: 45, rating: 80, attrs: { spd: 88 }, path: [{ x: LOS + 70, y: 45 }] }],
    defenders: [
      { id: 'CB', x: LOS + 7, y: 44, rating: 80, attrs: { spd: 86 }, assignment: zone('deep_third_L') },
      { id: 'FS', pos: 'S', x: LOS + 13, y: BALL_Y, rating: 80, assignment: zone('deep_third_M') },
    ],
  });
  let minOver = Infinity;
  let maxLat = 0;
  run(w, 4.5, (wd) => {
    minOver = Math.min(minOver, P(wd, 'CB').x - P(wd, 'X').x);
    if (wd.tick > 90) maxLat = Math.max(maxLat, Math.abs(P(wd, 'CB').y - P(wd, 'X').y));
  });
  assert.ok(minOver > 1, `the corner is never closer than ${minOver.toFixed(2)} yd over the top`);
  assert.ok(maxLat < 4, `and stays within ${maxLat.toFixed(2)} yd laterally`);
  assert.equal(P(w, 'CB').state, 'zone');
  assert.equal(P(w, 'CB').brain.cov.prim, P(w, 'X').idx);
  const th = threatsInZone(w, P(w, 'CB').idx);
  assert.equal(th.length, 1);
  assert.equal(th[0].id, 'X');
  assert.ok(th[0].inZone);
  // the middle-third safety has nobody: he cheats toward the only vertical but stays in his third and deeper than it
  const fs = P(w, 'FS');
  assert.ok(fs.y > BALL_Y + 1.2, `the free safety overlaps toward the vertical (${(fs.y - BALL_Y).toFixed(2)} yd)`);
  assert.ok(fs.y < BALL_Y + 9.5, 'without leaving his third');
  // a slower corner who does not bail in time is run past: speed still matters in zone
  const slow = buildWorld({
    params: NO_ERRORS,
    receivers: [{ id: 'X', x: LOS, y: 45, rating: 80, attrs: { spd: 99, acc: 99 }, path: [{ x: LOS + 70, y: 45 }] }],
    defenders: [{ id: 'CB', x: LOS + 5, y: 44, rating: 70, attrs: { spd: 70, acc: 60 }, assignment: zone('deep_third_L') }],
  });
  run(slow, 4.5);
  assert.ok(P(slow, 'X').x > P(slow, 'CB').x, 'a much faster receiver gets on top of a slow deep-third corner');
});

test('a deep-half safety splits two verticals and stays deeper than both', () => {
  const w = buildWorld({
    params: NO_ERRORS,
    receivers: [
      { id: 'X', x: LOS, y: 47, rating: 78, attrs: { spd: 84 }, path: [{ x: LOS + 70, y: 47 }] },
      { id: 'H', x: LOS, y: 34, rating: 78, attrs: { spd: 84 }, path: [{ x: LOS + 70, y: 34 }] },
    ],
    defenders: [{ id: 'FS', pos: 'S', x: LOS + 13, y: 36, rating: 80, attrs: { spd: 86 }, assignment: zone('deep_half_L') }],
  });
  run(w, 3.2);
  const fs = P(w, 'FS');
  assert.ok(fs.y > 34.5 && fs.y < 46.5, `between the two verticals (${fs.y.toFixed(1)})`);
  assert.ok(fs.x > P(w, 'X').x + 0.5 && fs.x > P(w, 'H').x + 0.5, 'over the top of both');
  assert.equal(threatsInZone(w, fs.idx).length, 2);
});

// ---- underneath zones

function curlFlatWorld(withFlat, attrs) {
  const receivers = [{ id: 'X', x: LOS, y: BALL_Y + 15, rating: 78, path: [{ x: LOS + 12, y: BALL_Y + 15, sharp: true, cutSpeed: 0.5 }, { x: LOS + 11, y: BALL_Y + 14 }], after: 'stop' }];
  if (withFlat) receivers.push({ id: 'RB', pos: 'RB', x: LOS - 5, y: BALL_Y + 2, rating: 78, path: [{ x: LOS + 1, y: BALL_Y + 12 }, { x: LOS + 2, y: BALL_Y + 21, sharp: true, cutSpeed: 0.5 }], after: 'stop' });
  return buildWorld({
    params: NO_ERRORS,
    receivers,
    defenders: [{ id: 'NB', pos: 'NB', x: LOS + 5, y: BALL_Y + 9, rating: 78, attrs: attrs ?? {}, assignment: zone('curl_flat_L') }],
  });
}

// distance from a point to the segment a - b
function laneDist(p, a, b) {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const l2 = ux * ux + uy * uy;
  let t = ((p.x - a.x) * ux + (p.y - a.y) * uy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - ux * t, p.y - a.y - uy * t);
}

test('curl-flat: he sits in the curl window until a route shows in the flat, then widens with it - which opens the curl', () => {
  const base = curlFlatWorld(false);
  const flood = curlFlatWorld(true);
  run(base, 3.2);
  run(flood, 3.2);
  const nb0 = P(base, 'NB');
  const nb1 = P(flood, 'NB');
  const lane0 = laneDist(nb0, P(base, 'QB'), P(base, 'X'));
  const lane1 = laneDist(nb1, P(flood, 'QB'), P(flood, 'X'));
  assert.ok(lane0 < 2.5, `no flat route: he is in the throwing lane to the curl (${lane0.toFixed(2)} yd off it)`);
  assert.ok(nb1.y > nb0.y + 3, `flat route: he widens (${nb1.y.toFixed(1)} vs ${nb0.y.toFixed(1)})`);
  assert.ok(lane1 > lane0 + 2.5, `and the curl window opens: ${lane1.toFixed(2)} vs ${lane0.toFixed(2)} yd from the lane`);
  assert.ok(dist(nb1, P(flood, 'RB')) < dist(nb0, { x: P(flood, 'RB').x, y: P(flood, 'RB').y }) - 3, 'he is closer to the flat route for it');
  assert.equal(nb1.brain.cov.prim, P(flood, 'RB').idx, 'he is relating to the back');
  assert.match(describeDefender(flood, nb1.idx), /relating to RB/);
  assert.match(describeDefender(base, nb0.idx), /relating to X/);
});

function crosserWorld(opts = {}) {
  return buildWorld({
    seed: opts.seed ?? 1,
    params: opts.params ?? NO_ERRORS,
    receivers: [{ id: 'H', x: LOS, y: BALL_Y - 11, rating: 78, attrs: { spd: 80 }, path: [{ x: LOS + 5, y: BALL_Y - 8 }, { x: LOS + 6.5, y: BALL_Y + 24 }] }],
    defenders: [
      { id: 'SAM', pos: 'ILB', x: LOS + 4.5, y: BALL_Y - 4.5, rating: 78, attrs: opts.attrs ?? {}, assignment: zone('hook_R') },
      { id: 'WILL', pos: 'ILB', x: LOS + 4.5, y: BALL_Y + 4.5, rating: 78, attrs: opts.attrs ?? {}, assignment: zone('hook_L') },
    ],
  });
}

test('a hook defender walls / carries a shallow crosser through his zone, then passes him to the next zone', () => {
  const w = crosserWorld();
  const sam = P(w, 'SAM');
  const will = P(w, 'WILL');
  const h = P(w, 'H');
  const lmY = BALL_Y - 4.5;
  let carried = 0;
  let maxSamY = -Infinity;
  let samRelates = 0;
  let willRelatesAt = -1;
  let closest = Infinity;
  run(w, 4, (wd) => {
    if (sam.brain.cov.prim === h.idx) { samRelates++; closest = Math.min(closest, dist(sam, h)); }
    maxSamY = Math.max(maxSamY, sam.y);
    if (sam.brain.cov.prim === h.idx && sam.vy > 1) carried++;
    if (willRelatesAt < 0 && will.brain.cov.prim === h.idx) willRelatesAt = wd.tick;
  });
  assert.ok(samRelates > 20, `the hook defender relates to the crosser (${samRelates} ticks)`);
  assert.ok(carried > 8, `and moves with him across the zone (${carried} ticks)`);
  assert.ok(maxSamY > lmY + 1.5, `he is carried ${(maxSamY - lmY).toFixed(2)} yd off his landmark`);
  assert.ok(closest < 3.5, `he gets within ${closest.toFixed(2)} yd of him (wall / collision)`);
  const pass = eventsOf(w, 'handoff_pass_off').filter((e) => e.actor === 'SAM');
  assert.equal(pass.length, 1, 'one pass-off');
  assert.equal(pass[0].target, 'WILL');
  assert.equal(pass[0].data.receiver, 'H');
  assert.match(pass[0].text, /SAM passes H out of his zone to WILL/);
  assert.ok(willRelatesAt > 0, 'the next hook defender picks him up');
  assert.ok(Math.abs(sam.y - lmY) < 3.5 && Math.abs(sam.x - LOS - 10) < 2.5, `the first hook defender lets him go and stays in his zone (${(sam.y - lmY).toFixed(2)}, ${(sam.x - LOS).toFixed(2)})`);
  assert.ok(dist(sam, h) > 8, 'he does not chase the crosser across the field');
  assert.equal(eventsOf(w, 'blown_assignment').length, 0, 'no communication errors with defCommErrorRate 0');
});

test('blown zone exchanges are seeded and rise as awareness / discipline fall; a blown exchange leaves the receiver unseen', () => {
  const count = (attrs, params) => {
    let blown = 0;
    let passes = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const w = crosserWorld({ seed, attrs, params: params ?? { perceptionNoise: 0, mentalErrorScale: 0 } });
      run(w, 3.2);
      const first = eventsOf(w, 'handoff_pass_off').filter((e) => e.actor === 'SAM');
      passes += first.length;
      for (const e of eventsOf(w, 'blown_assignment')) {
        if (e.data.from !== 'SAM') continue;
        blown++;
        assert.ok(e.data.roll < e.data.prob, 'the logged roll explains the error');
        assert.match(e.text, /WILL does not pick up H/);
      }
    }
    return { blown, passes };
  };
  const dull = count({ awr: 15, dis: 15, prc: 15 });
  const sharp = count({ awr: 95, dis: 95, prc: 95 });
  assert.ok(dull.passes >= 140 && sharp.passes >= 140, `exchanges happen: ${dull.passes}, ${sharp.passes}`);
  assert.ok(dull.blown > sharp.blown + 10, `blown exchanges: low awr/dis ${dull.blown}, high ${sharp.blown}`);
  assert.ok(dull.blown < 75, 'still a minority');
  assert.equal(count({ awr: 15, dis: 15, prc: 15 }, { perceptionNoise: 0, defCommErrorRate: 0 }).blown, 0, 'defCommErrorRate 0 switches them off');
  assert.ok(count({ awr: 15, dis: 15, prc: 15 }, { perceptionNoise: 0, defCommErrorRate: 3 }).blown > dull.blown + 15, 'and the slider scales them');
  // consequence: after a blown exchange the next defender picks the crosser up later (he has to see it for himself)
  const pickup = (seed, params) => {
    const v = crosserWorld({ seed, attrs: { awr: 15, dis: 15, prc: 15 }, params });
    let passTick = -1;
    let after = 0;
    run(v, 4, (wd) => {
      if (passTick < 0 && eventsOf(wd, 'handoff_pass_off').some((e) => e.actor === 'SAM')) passTick = wd.tick;
      if (passTick >= 0 && wd.tick - passTick < 45 && P(wd, 'WILL').brain.cov.prim === P(wd, 'H').idx) after++;
    });
    return { after, blown: eventsOf(v, 'blown_assignment').some((e) => e.data.from === 'SAM') };
  };
  let checked = 0;
  for (let seed = 1; seed <= 150 && checked < 5; seed++) {
    const bad = pickup(seed, { perceptionNoise: 0, mentalErrorScale: 0 });
    if (!bad.blown) continue;
    const good = pickup(seed, { perceptionNoise: 0, mentalErrorScale: 0, defCommErrorRate: 0 });
    assert.ok(good.after > 25, `seed ${seed}: a clean exchange has WILL on the crosser (${good.after} of 45 ticks)`);
    assert.equal(bad.after, 0, `seed ${seed}: after the blown call WILL does not relate to the crosser for the next 0.75 s`);
    checked++;
  }
  assert.ok(checked >= 3, 'found blown exchanges to examine');
});

test('sinking under a route behind him is limited by awareness (he cannot see it: his eyes are on the quarterback)', () => {
  const run1 = (awr) => {
    const w = buildWorld({
      params: QUIET,
      receivers: [{ id: 'Z', x: LOS, y: BALL_Y - 13, rating: 78, attrs: { spd: 88, acc: 90 }, path: [{ x: LOS + 14, y: BALL_Y - 13, sharp: true, cutSpeed: 4 }, { x: LOS + 14.5, y: BALL_Y + 20 }] }],
      defenders: [{ id: 'SAM', pos: 'ILB', x: LOS + 4.5, y: BALL_Y - 4.5, rating: 78, attrs: { awr }, assignment: zone('hook_R') }],
    });
    let sunk = 0;
    let closest = Infinity;
    let related = 0;
    run(w, 4.6, (wd) => {
      const s = P(wd, 'SAM');
      sunk = Math.max(sunk, s.x - LOS);
      closest = Math.min(closest, dist(s, P(wd, 'Z')));
      if (s.brain.cov.prim === P(wd, 'Z').idx) related++;
    });
    return { sunk, closest, related };
  };
  const aware = run1(99);
  const unaware = run1(10);
  assert.ok(aware.related > unaware.related + 10, `ticks relating to the dig behind him: awr 99 ${aware.related}, awr 10 ${unaware.related}`);
  assert.ok(aware.sunk > unaware.sunk + 0.5, `depth: ${aware.sunk.toFixed(2)} vs ${unaware.sunk.toFixed(2)}`);
  assert.ok(aware.closest < unaware.closest - 0.5, `closest to the dig: ${aware.closest.toFixed(2)} vs ${unaware.closest.toFixed(2)}`);
  assert.ok(aware.sunk < 14.5, `an underneath defender sinks, he does not become a deep one (${aware.sunk.toFixed(2)})`);
});

// ---- reading the quarterback

function eyesWorld(lookDy, params, attrs) {
  const w = buildWorld({
    params: { ...NO_ERRORS, ...(params ?? {}) },
    defenders: [{ id: 'MIKE', pos: 'ILB', x: LOS + 5, y: BALL_Y, rating: 75, attrs: attrs ?? {}, assignment: zone('middle_hook') }],
  });
  w.qb.lookX = LOS + 12;
  w.qb.lookY = BALL_Y + lookDy;
  return w;
}

test('zone defenders lean toward the quarterback\'s eyes: more with zone coverage skill and zoneBreakAggression, and a look-off moves them the wrong way', () => {
  const leanOf = (lookDy, params, attrs) => {
    const w = eyesWorld(lookDy, params, attrs);
    run(w, 3);
    return P(w, 'MIKE').y - BALL_Y;
  };
  const left = leanOf(10);
  const right = leanOf(-10);
  assert.ok(left > 1 && right < -1, `he leans with the eyes: ${left.toFixed(2)} / ${right.toFixed(2)}`);
  assert.ok(Math.abs(leanOf(10, { zoneBreakAggression: 0 })) < 0.3, 'aggression 0: he sits on his landmark');
  assert.ok(leanOf(10, { zoneBreakAggression: 1 }) > left + 1, 'aggression 1: he leans further');
  assert.ok(leanOf(10, {}, { zcv: 99 }) > leanOf(10, {}, { zcv: 20 }) + 0.8, 'better zone coverage reads the eyes better');
  // the eyes are perceived late: a change of look shows up only after his reaction time
  const w = eyesWorld(10);
  run(w, 2.5);
  const y0 = P(w, 'MIKE').y;
  w.qb.lookY = BALL_Y - 10;
  const flipTick = w.tick;
  let moved = -1;
  run(w, 4, (wd) => { if (moved < 0 && P(wd, 'MIKE').y < y0 - 0.05) moved = wd.tick; });
  const rt = P(w, 'MIKE').d.reactionTime;
  assert.ok((moved - flipTick) * DT >= rt - DT, `he reacts ${((moved - flipTick) * DT).toFixed(2)} s after the eyes move (reaction time ${rt.toFixed(2)})`);
  assert.ok((moved - flipTick) * DT < rt + 0.3);
  // look-off: the quarterback stares right, the dig comes open on the left
  const spot = { x: LOS + 12, y: BALL_Y + 7 };
  const honest = eyesWorld(8);
  const lookedOff = eyesWorld(-10);
  run(honest, 3);
  run(lookedOff, 3);
  assert.ok(dist(P(lookedOff, 'MIKE'), spot) > dist(P(honest, 'MIKE'), spot) + 2, 'the looked-off defender is further from the real throw');
});

test('robber: reads the quarterback, jumps an intermediate crosser, ignores a vertical outside him', () => {
  const build = (path) => buildWorld({
    params: NO_ERRORS,
    receivers: [{ id: 'Z', x: LOS, y: BALL_Y + 16, rating: 78, path }],
    defenders: [{ id: 'SS', pos: 'S', x: LOS + 8, y: BALL_Y + 2, rating: 80, assignment: zone('robber') }],
  });
  const dig = build([{ x: LOS + 12, y: BALL_Y + 16, sharp: true, cutSpeed: 3 }, { x: LOS + 12.5, y: BALL_Y - 22 }]);
  let closest = Infinity;
  let jumped = 0;
  run(dig, 4.2, (wd) => {
    closest = Math.min(closest, dist(P(wd, 'SS'), P(wd, 'Z')));
    if (P(wd, 'SS').brain.cov.prim === P(wd, 'Z').idx) jumped++;
  });
  assert.ok(jumped > 15, `the robber relates to the dig (${jumped} ticks)`);
  assert.ok(closest < 3, `and jumps it: within ${closest.toFixed(2)} yd`);
  const go = build([{ x: LOS + 60, y: BALL_Y + 16 }]);
  let related = 0;
  run(go, 3.5, (wd) => { if (P(wd, 'SS').brain.cov.prim >= 0) related++; });
  assert.equal(related, 0, 'a vertical outside is not the robber\'s');
  assert.ok(Math.abs(P(go, 'SS').x - LOS - 9) < 1.5, 'he stays at robber depth');
  assert.match(describeDefender(go, P(go, 'SS').idx), /robber/i);
});

test('spy mirrors the quarterback laterally at his depth and attacks a scramble; underneath zones come up under control, deep zones stay deep', () => {
  const w = buildWorld({
    params: NO_ERRORS,
    defenders: [
      { id: 'MIKE', pos: 'ILB', x: LOS + 4.5, y: BALL_Y, rating: 80, assignment: { type: 'spy', targetId: 'QB', depth: 5 } },
      { id: 'WILL', pos: 'ILB', x: LOS + 4.5, y: BALL_Y + 6, rating: 78, assignment: zone('hook_L') },
      { id: 'FS', pos: 'S', x: LOS + 13, y: BALL_Y, rating: 78, assignment: zone('deep_third_M') },
    ],
  });
  const qb = P(w, 'QB');
  const mike = P(w, 'MIKE');
  let target = { x: LOS - 6, y: BALL_Y - 9 };
  const rollOut = () => { qb.intent.tx = target.x; qb.intent.ty = target.y; qb.intent.speed = 6; qb.intent.mode = 'run'; qb.intent.arrive = true; };
  run(w, 2.4, null, rollOut);
  assert.equal(mike.state, 'spy');
  assert.ok(Math.abs(mike.y - qb.y) < 2.2, `the spy mirrors the rollout (${(mike.y - qb.y).toFixed(2)} yd off)`);
  assert.ok(Math.abs(mike.x - (LOS + 5)) < 1, 'at his depth');
  assert.deepEqual([currentResponsibility(w, mike.idx).kind, currentResponsibility(w, mike.idx).receiverIdx], ['spy', -1]);
  assert.match(describeDefender(w, mike.idx), /MIKE is spying the quarterback\.$/);
  const willDepth = P(w, 'WILL').x;
  // now he takes off
  target = { x: LOS + 20, y: BALL_Y - 12 };
  const d0 = dist(mike, qb);
  let speedMaxWill = 0;
  run(w, 4.1, (wd) => { speedMaxWill = Math.max(speedMaxWill, P(wd, 'WILL').speed); }, rollOut);
  assert.ok(dist(mike, qb) < d0 - 2 || dist(mike, qb) < 2, `the spy closes on the scrambling quarterback (${d0.toFixed(1)} -> ${dist(mike, qb).toFixed(1)})`);
  assert.match(describeDefender(w, mike.idx), /attacking the scramble/);
  const will = P(w, 'WILL');
  assert.ok(will.x < willDepth - 1.5, `the hook defender comes up (${(willDepth - will.x).toFixed(2)} yd)`);
  assert.ok(speedMaxWill < will.d.maxSpeed * 0.8, 'under control, not flat out');
  assert.ok(will.x > qb.x - 1, 'keeping the quarterback in front of him');
  assert.ok(P(w, 'FS').x - LOS > 13, 'the deep safety stays deep');
});

test('simulated pressure shows rush and then plays its drop; a delayed rusher hovers until his delay has run', () => {
  const w = buildWorld({
    params: QUIET,
    defenders: [
      { id: 'SAM', pos: 'OLB', x: LOS + 2, y: BALL_Y - 5, rating: 78, assignment: { type: 'blitz', lane: 'B_R', delay: 0, sim: true, dropTo: zone('hook_R') } },
      { id: 'WILL', pos: 'OLB', x: LOS + 4, y: BALL_Y + 5, rating: 78, assignment: { type: 'blitz', lane: 'B_L', delay: 1.0 } },
    ],
  });
  const sam = P(w, 'SAM');
  const will = P(w, 'WILL');
  assert.ok(isCoverageDefender(sam) && !isCoverageDefender(will));
  run(w, 0.35);
  assert.equal(sam.state, 'rush', 'he shows the rush first');
  assert.ok(sam.x < LOS + 2 - 0.1, 'stepping toward the line');
  assert.equal(currentResponsibility(w, sam.idx).kind, 'blitz_show');
  assert.equal(currentResponsibility(w, will.idx).kind, 'hold');
  assert.ok(will.speed < 0.2, 'the delayed rusher holds his spot');
  assert.match(describeDefender(w, will.idx), /hovering/);
  run(w, 3.6);
  assert.equal(sam.state, 'zone');
  assert.ok(Math.hypot(sam.x - LOS - 10, sam.y - (BALL_Y - 4.5)) < 0.75, 'then drops to his zone');
  assert.equal(currentResponsibility(w, sam.idx).zone, 'hook_R');
  assert.equal(currentResponsibility(w, will.idx).kind, 'rush');
});

test('real plays: every zone defender of every zone coverage is near his landmark or relating to a threat at 2 s, and telemetry is written', () => {
  for (const coverageId of ['cover2', 'tampa2', 'cover3', 'cover3_buzz', 'cover3_sky', 'cover3_cloud', 'cover4_drop', 'cover6', 'zone_blitz', 'cover1_robber']) {
    const w = createWorld(realPlay(coverageId, 21), { seed: 21, record: false });
    while (w.tick < w.snapTick + 120 && w.phase !== 'dead') step(w);
    if (w.phase === 'dead') continue;
    for (let i = 11; i < 22; i++) {
      const p = w.players[i];
      if (!isCoverageDefender(p) || p.assignment.type !== 'zone' || p.engagedWith >= 0) continue;
      const r = currentResponsibility(w, i);
      if (r.kind === 'ball') continue;
      assert.equal(r.kind, 'zone', `${coverageId} ${p.id}`);
      const lmX = w.losX + p.assignment.landmark.dx;
      const lmY = w.ballY + p.assignment.landmark.dy;
      const off = Math.hypot(p.x - lmX, p.y - lmY);
      const th = threatsInZone(w, i);
      assert.ok(off < 7.5 || th.length > 0 || p.brain.cov.prim >= 0, `${coverageId} ${p.id}: ${off.toFixed(1)} yd from the landmark with no threat`);
      assert.ok(describeDefender(w, i).startsWith(p.id));
    }
    for (const idx of w.eligible) {
      assert.ok(w.metrics.separation[idx] > 0, `${coverageId}: separation telemetry for ${w.players[idx].id}`);
      assert.ok(w.metrics.nearestDefenderIdx[idx] >= 11);
    }
  }
});
