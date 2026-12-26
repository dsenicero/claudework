// Man coverage technique (SPEC section 5): cushion, hip flip, mirroring, reaction + recognition delays, bites,
// press, trail, recovery, doubles, motion. Synthetic worlds: the defense only ever sees the receiver run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DT } from '../../src/core/constants.js';
import { coverageTargetIdx, currentResponsibility, describeDefender, MAN_TRAIL_DEPTH } from '../../src/sim/coverageBrain.js';
import { buildWorld, run, tick, P, LOS, BALL_Y, man, eventsOf } from './helpers.js';

const NO_ERRORS = { mentalErrorScale: 0, defCommErrorRate: 0, perceptionNoise: 0 };

function goWorld(wrSpd, cbSpd, opts = {}) {
  return buildWorld({
    seed: opts.seed ?? 1,
    params: opts.params ?? NO_ERRORS,
    receivers: [{ id: 'X', x: LOS, y: 45, rating: 80, attrs: { spd: wrSpd, acc: 85 }, path: [{ x: LOS + 70, y: 45 }] }],
    defenders: [{
      id: 'CB', x: LOS + (opts.cushion ?? 7), y: 45, rating: 80, attrs: { spd: cbSpd, acc: 85, awr: 99, ...(opts.attrs ?? {}) },
      assignment: man('X', opts.technique ?? 'off', opts.leverage ?? 'head', opts.cushion ?? 7),
    }],
  });
}

function sepOf(w) {
  const x = P(w, 'X');
  const c = P(w, 'CB');
  return Math.hypot(c.x - x.x, c.y - x.y);
}

test('off man vs a go: an equally fast corner stays in phase; a receiver 15 speed points faster beats him', () => {
  const even = goWorld(85, 85);
  let worst = 0;
  run(even, 5, (w) => { if (w.tick > 90) worst = Math.max(worst, sepOf(w)); });
  const x = P(even, 'X');
  const c = P(even, 'CB');
  assert.ok(worst < 4, `equal speed: never more than a few yards away (max ${worst.toFixed(2)})`);
  assert.ok(sepOf(even) < 2, `equal speed: in phase at 5 s (${sepOf(even).toFixed(2)} yd)`);
  assert.ok(c.x - x.x > -0.5, `equal speed is not automatically beaten (corner ${(c.x - x.x).toFixed(2)} yd over the top)`);

  const fast = goWorld(95, 80);
  const gaps = [];
  run(fast, 5.5, (w) => { if (w.tick % 30 === 0) gaps.push(P(w, 'CB').x - P(w, 'X').x); });
  const fx = P(fast, 'X');
  const fc = P(fast, 'CB');
  assert.ok(fx.x - fc.x > 1.5, `15 points faster: receiver is behind the corner by ${(fx.x - fc.x).toFixed(2)} yd`);
  assert.ok(gaps[gaps.length - 1] < gaps[gaps.length - 3] - 0.3, 'and the gap keeps growing');
  assert.equal(fc.state, 'trail', 'the beaten corner is trailing');
  assert.match(describeDefender(fast, fc.idx), /beaten and trailing/);
  // within a few yards all the same: speed is an advantage, not an automatic touchdown
  assert.ok(sepOf(fast) < 5, `still within a few yards (${sepOf(fast).toFixed(2)})`);
});

test('speed matters gradually: the faster the receiver, the further behind the corner ends up', () => {
  const lead = [80, 85, 90, 95, 99].map((spd) => {
    const w = goWorld(spd, 82);
    run(w, 5);
    return P(w, 'X').x - P(w, 'CB').x;
  });
  for (let i = 1; i < lead.length; i++) assert.ok(lead[i] >= lead[i - 1] - 0.05, `monotone: ${lead.map((v) => v.toFixed(2))}`);
  assert.ok(lead[4] - lead[0] > 2, `spread ${lead.map((v) => v.toFixed(2))}`);
});

test('off man backpedals while the cushion holds, then opens the hips; the flip costs time by agility / man coverage', () => {
  const w = goWorld(85, 85);
  const modes = [];
  let flipTick = -1;
  let pedalTicks = 0;
  run(w, 2.5, (wd) => {
    const cov = P(wd, 'CB').brain.cov;
    if (modes[modes.length - 1] !== cov.mp) modes.push(cov.mp);
    if (cov.mp === 'pedal' && P(wd, 'CB').intent.mode === 'backpedal') pedalTicks++;
    if (cov.mp === 'flip' && flipTick < 0) flipTick = wd.tick;
  });
  assert.deepEqual(modes, ['pedal', 'flip', 'run']);
  assert.ok(pedalTicks > 20, 'he backpedals first');
  const flipLen = (attrs) => {
    const v = goWorld(85, 85, { attrs });
    let n = 0;
    run(v, 3, (wd) => { if (P(wd, 'CB').brain.cov.mp === 'flip') n++; });
    return n;
  };
  const stiff = flipLen({ agi: 40, cod: 40, mcv: 40 });
  const fluid = flipLen({ agi: 99, cod: 99, mcv: 99 });
  assert.ok(stiff > fluid + 3, `hip flip ticks: stiff ${stiff} vs fluid ${fluid}`);
});

// Receiver on the offense's right runs a 12 yd stem and breaks OUT (toward y = 0); the corner shades his inside hip,
// so any movement of the corner toward the sideline is a reaction to the break.
function outWorld(attrs, params, seed) {
  return buildWorld({
    seed: seed ?? 1,
    params: params ?? NO_ERRORS,
    receivers: [{ id: 'X', x: LOS, y: 14, rating: 80, path: [{ x: LOS + 12, y: 14, sharp: true }, { x: LOS + 12, y: -5 }] }],
    defenders: [{ id: 'CB', x: LOS + 7, y: 14, rating: 80, attrs: { awr: 99, ...attrs }, assignment: man('X', 'off', 'head', 7) }],
  });
}

function breakTiming(attrs) {
  const w = outWorld(attrs);
  let wrBreak = -1;
  let cbBreak = -1;
  let sep = 0;
  run(w, 4, (wd) => {
    const x = P(wd, 'X');
    const c = P(wd, 'CB');
    // "break" = the velocity is mostly toward the sideline
    if (wrBreak < 0 && x.vy < -1 && Math.abs(x.vy) > Math.abs(x.vx)) wrBreak = wd.tick;
    if (wrBreak >= 0 && wd.tick === wrBreak + 55) sep = Math.hypot(c.x - x.x, c.y - x.y);
    // the corner's change of direction: the first tick he steers clearly outside the stem line (he shades the inside
    // hip at y = 15, so anything below 13 is a reaction to the out-break, not to the receiver throttling down)
    if (wrBreak >= 0 && cbBreak < 0 && c.intent.ty < 13 && c.intent.mode === 'run') cbBreak = wd.tick;
  });
  return { w, wrBreak, cbBreak, delay: (cbBreak - wrBreak) * DT, cb: P(w, 'CB'), sep };
}

test('off man reacts to a cut only after reaction time + route recognition; better rea / rrc react sooner', () => {
  const avg = breakTiming({ rea: 70, rrc: 70, prc: 70 });
  assert.ok(avg.wrBreak > 0 && avg.cbBreak > avg.wrBreak, 'both broke');
  // never sooner than his physical reaction time; roughly reaction + recognition (+ the time to redirect his body)
  assert.ok(avg.delay >= avg.cb.d.reactionTime - DT, `delay ${avg.delay.toFixed(2)} >= reaction ${avg.cb.d.reactionTime.toFixed(2)}`);
  assert.ok(avg.delay < avg.cb.d.reactionTime + avg.cb.d.routeRecogTime + 0.15, `delay ${avg.delay.toFixed(2)} is about reaction ${avg.cb.d.reactionTime.toFixed(2)} + a share of recognition ${avg.cb.d.routeRecogTime.toFixed(2)}`);
  const rec = eventsOf(avg.w, 'recognition');
  assert.equal(rec.length, 1);
  assert.equal(rec[0].actor, 'CB');
  assert.equal(rec[0].target, 'X');
  assert.ok(rec[0].data.delay > 0 && rec[0].data.delay < avg.cb.d.routeRecogTime, 'recognition costs a share of routeRecogTime');

  const sharp = breakTiming({ rea: 99, rrc: 99, prc: 99 });
  const slow = breakTiming({ rea: 35, rrc: 35, prc: 35 });
  assert.ok(sharp.delay < avg.delay && avg.delay < slow.delay, `delays ${sharp.delay.toFixed(2)} < ${avg.delay.toFixed(2)} < ${slow.delay.toFixed(2)}`);
  // each attribute matters on its own
  const reaOnly = breakTiming({ rea: 99, rrc: 35, prc: 35 });
  const rrcOnly = breakTiming({ rea: 35, rrc: 99, prc: 35 });
  assert.ok(reaOnly.delay < slow.delay, `rea alone: ${reaOnly.delay.toFixed(2)} < ${slow.delay.toFixed(2)}`);
  assert.ok(rrcOnly.delay < slow.delay, `rrc alone: ${rrcOnly.delay.toFixed(2)} < ${slow.delay.toFixed(2)}`);
  // and the late defender gives up more separation at the break
  assert.ok(slow.sep > sharp.sep + 0.5, `separation 0.9 s after the break: ${slow.sep.toFixed(2)} vs ${sharp.sep.toFixed(2)} yd`);
});

test('the recognition delay scales with the Coaching-Lab recognitionDelayScale and with per-play recognition variance', () => {
  const delayWith = (params, variance) => {
    const w = outWorld({ rea: 70, rrc: 50, prc: 50 }, { ...NO_ERRORS, ...params });
    if (variance) P(w, 'CB').variance.recognition = variance;
    run(w, 4);
    return eventsOf(w, 'recognition')[0].data.delay;
  };
  const base = delayWith({});
  assert.ok(delayWith({ recognitionDelayScale: 2.5 }) > base * 1.8);
  assert.ok(delayWith({ recognitionDelayScale: 0.4 }) < base * 0.7);
  assert.ok(delayWith({}, 1.6) > base * 1.3);
});

test('bites on a break are seeded and attribute-driven (dis, rrc), cost time, and are logged as false_step', () => {
  const bites = (attrs, params) => {
    let n = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const w = outWorld({ rea: 70, awr: 70, ...attrs }, params ?? { perceptionNoise: 0 }, seed);
      run(w, 3.2);
      n += eventsOf(w, 'false_step').filter((e) => e.data.kind === 'bite').length;
    }
    return n;
  };
  const undisciplined = bites({ dis: 15, rrc: 20, prc: 20 });
  const disciplined = bites({ dis: 95, rrc: 95, prc: 95 });
  assert.ok(undisciplined > disciplined + 15, `bites: undisciplined ${undisciplined}, disciplined ${disciplined}`);
  assert.ok(undisciplined > 20 && undisciplined < 110);
  assert.ok(bites({ dis: 15, rrc: 20, prc: 20 }, { mentalErrorScale: 0, perceptionNoise: 0 }) === 0, 'mentalErrorScale 0 switches bites off');
  assert.ok(bites({ dis: 15, rrc: 95, prc: 20 }) < undisciplined, 'route recognition reduces bites');

  // a double move: stem, break out, then up the sideline. The corner who bites on the first break is beaten deep.
  const doubleMove = (seed) => buildWorld({
    seed, params: { perceptionNoise: 0 },
    receivers: [{ id: 'X', x: LOS, y: 14, rating: 80, attrs: { spd: 85 }, path: [{ x: LOS + 9, y: 14, sharp: true }, { x: LOS + 9.5, y: 11, sharp: true }, { x: LOS + 60, y: 10 }] }],
    defenders: [{ id: 'CB', x: LOS + 7, y: 14, rating: 80, attrs: { spd: 85, dis: 5, rrc: 80, prc: 80, awr: 40 }, assignment: man('X', 'off', 'head', 7) }],
  });
  const behind = { bit: [], clean: [] };
  for (let seed = 1; seed <= 60; seed++) {
    const w = doubleMove(seed);
    let bitFirst = false;
    run(w, 4.6, (wd) => {
      if (!bitFirst && eventsOf(wd, 'false_step').some((e) => e.data.kind === 'bite' && e.tick < 190)) bitFirst = true;
    });
    const ev = eventsOf(w, 'false_step').filter((e) => e.data.kind === 'bite');
    for (const e of ev) {
      assert.match(e.text, /CB bites on the break by X/);
      assert.ok(e.data.roll < e.data.prob && e.data.prob > 0 && e.data.sec > 0);
    }
    (ev.length > 0 ? behind.bit : behind.clean).push(P(w, 'X').x - P(w, 'CB').x);
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(behind.bit.length >= 5 && behind.clean.length >= 5, `bit ${behind.bit.length}, clean ${behind.clean.length}`);
  assert.ok(mean(behind.bit) > mean(behind.clean) + 0.4, `biting costs ground: ${mean(behind.bit).toFixed(2)} vs ${mean(behind.clean).toFixed(2)} yd behind`);
});

test('leverage: inside / outside shade the correct hip; a seeded awareness mistake flips it', () => {
  const side = (leverage, y) => {
    const w = buildWorld({
      params: NO_ERRORS,
      receivers: [{ id: 'X', x: LOS, y, rating: 80, path: [{ x: LOS + 70, y }] }],
      defenders: [{ id: 'CB', x: LOS + 7, y, rating: 80, attrs: { awr: 99 }, assignment: man('X', 'off', leverage, 7) }],
    });
    run(w, 4);
    return P(w, 'CB').y - P(w, 'X').y;
  };
  // receiver on the offense's left (y > ball): inside is toward smaller y
  assert.ok(side('inside', 45) < -0.5);
  assert.ok(side('outside', 45) > 0.5);
  assert.ok(side('inside', 8) > 0.5);
  assert.ok(side('outside', 8) < -0.5);
  let wrong = 0;
  let wrongSmart = 0;
  for (let seed = 1; seed <= 150; seed++) {
    for (const awr of [10, 95]) {
      const w = buildWorld({
        seed, params: { perceptionNoise: 0 },
        receivers: [{ id: 'X', x: LOS, y: 45, rating: 80, path: [{ x: LOS + 70, y: 45 }] }],
        defenders: [{ id: 'CB', x: LOS + 7, y: 45, rating: 80, attrs: { awr, dis: awr, prc: awr }, assignment: man('X', 'off', 'inside', 7) }],
      });
      run(w, 3.5);
      const ev = eventsOf(w, 'false_step').filter((e) => e.data.kind === 'leverage');
      if (ev.length) {
        assert.ok(P(w, 'CB').y - P(w, 'X').y > 0.3, 'wrong leverage is physically the wrong hip');
        assert.ok(ev[0].data.roll < ev[0].data.prob);
        if (awr === 10) wrong++; else wrongSmart++;
      }
    }
  }
  assert.ok(wrong > wrongSmart + 5, `leverage mistakes: awr 10 -> ${wrong}, awr 95 -> ${wrongSmart}`);
});

test('press: the corner jams at the line for a window set by press skill, then turns and runs', () => {
  const jam = (prs) => {
    const w = goWorld(85, 85, { technique: 'press', cushion: 1, attrs: { prs, str: prs } });
    let ticks = 0;
    let depthAt1 = 0;
    run(w, 3, (wd) => {
      if (P(wd, 'CB').brain.cov.mp === 'press') ticks++;
      if (wd.tick === 60) depthAt1 = P(wd, 'X').x - LOS;
    });
    return { ticks, depthAt1, w };
  };
  const good = jam(95);
  const bad = jam(30);
  assert.ok(good.ticks > bad.ticks + 8, `jam window: ${good.ticks} vs ${bad.ticks} ticks`);
  assert.ok(good.ticks * DT < 1.2 && bad.ticks > 5);
  // the jam is physical: the receiver gets off the line later against the better press corner
  assert.ok(good.depthAt1 < bad.depthAt1, `release depth at 1 s: ${good.depthAt1.toFixed(2)} vs ${bad.depthAt1.toFixed(2)}`);
  const free = goWorld(85, 85);
  run(free, 1);
  assert.ok(good.depthAt1 < P(free, 'X').x - LOS - 0.5, 'a pressed receiver is slower off the line than a free one');
  assert.match(describeDefender(goWorld(85, 85, { technique: 'press', cushion: 1 }), 11), /press man on X/);
});

test('trail technique sits on the hip underneath; recovery speed (rcv) closes ground when beaten', () => {
  const w = goWorld(85, 85, { technique: 'trail', leverage: 'inside', cushion: 4 });
  run(w, 4);
  const x = P(w, 'X');
  const c = P(w, 'CB');
  assert.equal(c.state, 'trail');
  assert.ok(x.x - c.x > 0.4 && x.x - c.x < 2.5, `trail depth ${(x.x - c.x).toFixed(2)}`);
  assert.ok(c.y < x.y - 0.4, 'inside hip');
  // a corner beaten off the line (no cushion, poor acceleration, the receiver is gone before he is moving): the
  // recovery burst (rcv) is what gets him back into phase
  const behindWith = (rcv) => {
    const v = buildWorld({
      params: NO_ERRORS,
      receivers: [{ id: 'X', x: LOS, y: 45, rating: 80, attrs: { spd: 84, acc: 99 }, path: [{ x: LOS + 70, y: 45 }] }],
      defenders: [{ id: 'CB', x: LOS + 1, y: 44, rating: 70, attrs: { spd: 90, acc: 45, rcv, awr: 99, rea: 50 }, assignment: man('X', 'off', 'inside', 1) }],
    });
    let trailTicks = 0;
    run(v, 2.6, (wd) => { if (P(wd, 'CB').state === 'trail') trailTicks++; });
    assert.ok(trailTicks > 30, 'he is beaten and trailing');
    return P(v, 'X').x - P(v, 'CB').x;
  };
  const slowRec = behindWith(10);
  const fastRec = behindWith(99);
  assert.ok(fastRec < slowRec - 0.3, `yards behind with rcv 99 ${fastRec.toFixed(2)} vs rcv 10 ${slowRec.toFixed(2)}`);
});

test('double / bracket roles take their side of the receiver', () => {
  const where = (role) => {
    const w = buildWorld({
      params: NO_ERRORS,
      receivers: [{ id: 'X', x: LOS, y: 45, rating: 75, path: [{ x: LOS + 14, y: 45, sharp: true, cutSpeed: 0.5 }], after: 'stop' }],
      defenders: [{ id: 'S', pos: 'S', x: LOS + 12, y: 40, rating: 80, assignment: { type: 'double', targetId: 'X', role } }],
    });
    run(w, 4.5);
    assert.equal(currentResponsibility(w, P(w, 'S').idx).kind, 'double');
    assert.equal(coverageTargetIdx(w, P(w, 'S')), P(w, 'X').idx);
    return { dx: P(w, 'S').x - P(w, 'X').x, dy: P(w, 'S').y - P(w, 'X').y, text: describeDefender(w, P(w, 'S').idx) };
  };
  const over = where('over');
  const under = where('under');
  const inside = where('inside');
  const outside = where('outside');
  assert.ok(over.dx > 3, `over the top by ${over.dx.toFixed(2)}`);
  assert.ok(under.dx < -1.5, `underneath by ${under.dx.toFixed(2)}`);
  assert.ok(inside.dy < -1.2 && outside.dy > 1.2, `inside ${inside.dy.toFixed(2)} outside ${outside.dy.toFixed(2)}`);
  assert.match(over.text, /bracketing X \(over\)/);
});

test('motion: a man defender travels with his man before the snap; nobody moves when nobody is in motion', () => {
  const build = (motion) => {
    const w = buildWorld({
      phase: 'presnap', snapTick: 260, params: NO_ERRORS,
      receivers: [{ id: 'H', x: LOS - 1, y: 36, rating: 75, path: [{ x: LOS + 30, y: 18 }] }, { id: 'X', x: LOS, y: 46, rating: 75, path: [{ x: LOS + 30, y: 46 }] }],
      defenders: [
        { id: 'NB', x: LOS + 5, y: 35, rating: 75, assignment: man('H', 'off', 'inside', 5) },
        { id: 'CB', x: LOS + 7, y: 46, rating: 75, assignment: man('X', 'off', 'outside', 7) },
        { id: 'FS', pos: 'S', x: LOS + 14, y: 27, rating: 75, assignment: { type: 'zone', zone: 'deep_third_M', landmark: { dx: 15, dy: 0 }, width: 18, depth: 40 } },
      ],
    });
    const h = P(w, 'H');
    for (let i = 0; i < 260; i++) {
      tick(w, () => {
        // the motion man jogs across the formation (the test moves him: no route runner here)
        if (motion && w.tick >= 20) h.intent = { tx: LOS - 1, ty: 18, speed: 6, mode: 'run', arrive: true };
      });
    }
    return w;
  };
  const still = build(false);
  assert.ok(Math.abs(P(still, 'NB').y - 35) < 1e-9 && Math.abs(P(still, 'CB').y - 46) < 1e-9 && Math.abs(P(still, 'FS').y - 27) < 1e-9);
  const moved = build(true);
  const h = P(moved, 'H');
  assert.ok(h.y < 22, `the motion man crossed (${h.y.toFixed(1)})`);
  assert.ok(Math.abs(P(moved, 'NB').y - (h.y - 1)) < 2.5, `the nickel went with him: ${P(moved, 'NB').y.toFixed(1)} vs ${h.y.toFixed(1)}`);
  assert.ok(Math.abs(P(moved, 'NB').x - (LOS + 5)) < 0.5, 'at his depth');
  assert.ok(Math.abs(P(moved, 'CB').y - 46) < 1e-9, 'the other corner stays');
  assert.ok(Math.abs(P(moved, 'FS').y - 27) < 1e-9, 'zone defenders do not chase motion');
});

test('man responsibility helpers', () => {
  const w = goWorld(85, 85);
  const cb = P(w, 'CB');
  assert.deepEqual(currentResponsibility(w, cb.idx), { kind: 'man', receiverIdx: P(w, 'X').idx, zone: null, since: 0 });
  run(w, 1);
  const r = currentResponsibility(w, cb.idx);
  assert.equal(r.kind, 'man');
  assert.equal(r.receiverIdx, P(w, 'X').idx);
  assert.equal(cb.brain.lookAt, P(w, 'X').idx, 'man eyes are on the man');
  assert.match(describeDefender(w, cb.idx), /^CB is in off man on X/);
  assert.ok(MAN_TRAIL_DEPTH > 0);
});
